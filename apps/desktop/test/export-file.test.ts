import { access, mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  decodeExportBase64,
  readExportSavePayload,
  sanitizeExportFileName,
  uniqueExportFilePath,
  writeExportFileExclusive
} from '../electron/export-file';

const XLSX_BYTES = 'UEsDBAoAAAAAAAAAIQAAAAAAAAAAAAAAAA==';
const XLSX_BUFFER = Buffer.from(XLSX_BYTES, 'base64');

describe('导出文件保存', () => {
  const tempDirs: string[] = [];

  async function tempDir(): Promise<string> {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'factory-export-'));
    tempDirs.push(directory);
    return directory;
  }

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('文件名只保留 basename、清理非法字符并固定 .xlsx', () => {
    expect(sanitizeExportFileName('../../简易出入库表(1).xlsx')).toBe('简易出入库表(1).xlsx');
    expect(sanitizeExportFileName('流水:2026*30.XLSX')).toBe('流水_2026_30.xlsx');
    expect(sanitizeExportFileName('   ')).toBe('出入库流水.xlsx');
  });

  it('默认路径避开已有文件，不覆盖原模板或旧导出', () => {
    const directory = '/tmp/exports';
    const existing = new Set([
      path.join(directory, '流水.xlsx'),
      path.join(directory, '流水 (2).xlsx')
    ]);
    expect(uniqueExportFilePath(directory, '流水.xlsx', (file) => existing.has(file))).toBe(
      path.join(directory, '流水 (3).xlsx')
    );
    expect(uniqueExportFilePath(directory, '新流水.xlsx', () => false)).toBe(
      path.join(directory, '新流水.xlsx')
    );
  });

  it('只接受带 ZIP 头的 .xlsx base64', () => {
    expect(decodeExportBase64(XLSX_BYTES)?.subarray(0, 4).toString('hex')).toBe('504b0304');
    expect(decodeExportBase64(Buffer.from('not excel').toString('base64'))).toBeNull();
    expect(decodeExportBase64('')).toBeNull();
    expect(decodeExportBase64('这不是 base64')).toBeNull();
  });

  it('主进程入参收窄：必须同时有合法文件名与 .xlsx 内容', () => {
    expect(readExportSavePayload({ fileName: '../流水.xlsx', base64: XLSX_BYTES })).toMatchObject({
      fileName: '流水.xlsx'
    });
    expect(readExportSavePayload({ fileName: '', base64: XLSX_BYTES })).toBeNull();
    expect(readExportSavePayload({ fileName: '流水.xlsx', base64: 'bad' })).toBeNull();
    expect(readExportSavePayload(null)).toBeNull();
    expect(readExportSavePayload('流水.xlsx')).toBeNull();
  });

  it('目标不存在时补齐 .xlsx 并新建文件', async () => {
    const directory = await tempDir();
    const target = path.join(directory, '流水');

    const result = await writeExportFileExclusive(target, XLSX_BUFFER);

    expect(result.fileName).toBe('流水.xlsx');
    expect(result.filePath).toBe(path.join(directory, '流水.xlsx'));
    expect(result.renamed).toBe(false);
    await expect(readFile(result.filePath)).resolves.toEqual(XLSX_BUFFER);
  });

  it('目标已带 .xlsx 时直接新建，不重复追加扩展名', async () => {
    const directory = await tempDir();
    const target = path.join(directory, '流水.XLSX');

    const result = await writeExportFileExclusive(target, XLSX_BUFFER);

    expect(result.fileName).toBe('流水.XLSX');
    expect(result.renamed).toBe(false);
    await expect(readFile(target)).resolves.toEqual(XLSX_BUFFER);
  });

  it('既有目标带扩展名时保留旧文件，自动另存为带序号的新文件', async () => {
    const directory = await tempDir();
    const target = path.join(directory, '流水.xlsx');
    await writeFile(target, 'old workbook');

    const result = await writeExportFileExclusive(target, XLSX_BUFFER);

    expect(result.fileName).toBe('流水 (2).xlsx');
    expect(result.renamed).toBe(true);
    await expect(readFile(target, 'utf8')).resolves.toBe('old workbook');
    await expect(readFile(result.filePath)).resolves.toEqual(XLSX_BUFFER);
  });

  it('补扩展名后的目标已存在时同样不覆盖，并保留无扩展名的旧文件', async () => {
    const directory = await tempDir();
    const noExtension = path.join(directory, '流水');
    await writeFile(noExtension, 'old raw file');
    await writeFile(`${noExtension}.xlsx`, 'old workbook');

    const result = await writeExportFileExclusive(noExtension, XLSX_BUFFER);

    expect(result.fileName).toBe('流水 (2).xlsx');
    expect(result.renamed).toBe(true);
    await expect(readFile(noExtension, 'utf8')).resolves.toBe('old raw file');
    await expect(readFile(`${noExtension}.xlsx`, 'utf8')).resolves.toBe('old workbook');
    await expect(readFile(result.filePath)).resolves.toEqual(XLSX_BUFFER);
  });

  it('并发写同一路径时各自排他新建，不覆盖也不写坏文件', async () => {
    const directory = await tempDir();
    const target = path.join(directory, '并发.xlsx');

    const results = await Promise.all(
      Array.from({ length: 5 }, () => writeExportFileExclusive(target, XLSX_BUFFER))
    );

    const paths = results.map((result) => result.filePath);
    expect(new Set(paths).size).toBe(5);
    expect(results.filter((result) => result.renamed)).toHaveLength(4);
    await Promise.all(
      results.map(async (result) => {
        await expect(readFile(result.filePath)).resolves.toEqual(XLSX_BUFFER);
      })
    );
  });

  it('写入失败时关闭句柄并删除写了一半的文件', async () => {
    const directory = await tempDir();
    const target = path.join(directory, '写失败.xlsx');

    await expect(
      writeExportFileExclusive(target, XLSX_BUFFER, async (filePath) => {
        const handle = await open(filePath, 'wx');
        return {
          writeFile: async () => {
            await handle.writeFile('half written');
            throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
          },
          close: () => handle.close()
        };
      })
    ).rejects.toThrow('disk full');

    await expect(access(target)).rejects.toThrow();
    await expect(readdir(directory)).resolves.toEqual([]);
  });

  it('目录不存在等非竞争错误直接失败，不重试也不误删', async () => {
    const directory = await tempDir();
    const target = path.join(directory, 'missing', '流水.xlsx');

    await expect(writeExportFileExclusive(target, XLSX_BUFFER)).rejects.toMatchObject({
      code: 'ENOENT'
    });
    await expect(readdir(directory)).resolves.toEqual([]);
  });
});
