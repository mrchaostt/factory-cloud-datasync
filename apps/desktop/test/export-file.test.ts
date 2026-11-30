import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decodeExportBase64,
  readExportSavePayload,
  sanitizeExportFileName,
  uniqueExportFilePath
} from '../electron/export-file';

const XLSX_BYTES = 'UEsDBAoAAAAAAAAAIQAAAAAAAAAAAAAAAA==';

describe('导出文件保存', () => {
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
});
