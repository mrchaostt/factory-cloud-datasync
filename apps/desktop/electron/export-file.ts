import { existsSync } from 'node:fs';
import { open, unlink } from 'node:fs/promises';
import path from 'node:path';

/** 单日流水工作簿远小于该上限；超限直接拒绝，避免主进程被大 payload 拖住 */
const MAX_EXPORT_BYTES = 64 * 1024 * 1024;

const XLSX_EXTENSION = '.xlsx';

/** 同名候选过多时直接放弃，避免在异常目录里无限重试 */
const MAX_FILE_CANDIDATES = 1000;

/** 排他创建的最小文件句柄接口，测试可注入写失败以验证半文件清理 */
export interface ExclusiveFileHandle {
  writeFile(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

export type OpenExclusiveFile = (filePath: string) => Promise<ExclusiveFileHandle>;

export interface ExportFileWriteResult {
  filePath: string;
  fileName: string;
  /** 目标路径已被占用，实际写入的是自动编号的新文件 */
  renamed: boolean;
}

/** 目标位置连续同名文件过多，无法再找到可用的排他路径 */
export class ExportFileNameConflictError extends Error {
  constructor() {
    super('目标位置同名文件过多，请换一个文件名或保存目录后重试。');
    this.name = 'ExportFileNameConflictError';
  }
}

/** base64 编码后的长度上限（含少量 padding 余量），先于解码拒绝超大字符串 */
const MAX_BASE64_LENGTH = Math.ceil(MAX_EXPORT_BYTES / 3) * 4 + 4;

/** .xlsx 是 ZIP 容器，正常文件以 PK\x03\x04 开头 */
const XLSX_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

const FALLBACK_NAME = '出入库流水';

/** 只保留文件名，并清掉 Windows / macOS 下不合法的字符；固定使用 .xlsx 扩展名 */
export function sanitizeExportFileName(name: string): string {
  const base = path
    .basename(name.trim())
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '');
  const stem = base.replace(/\.xlsx$/i, '').trim() || FALLBACK_NAME;
  return `${stem.slice(0, 80)}.xlsx`;
}

/**
 * 在目录里挑一个不存在的默认文件名，例如 `流水.xlsx` 已存在时改用 `流水 (2).xlsx`。
 * 仅用于另存对话框的默认值；真正落盘时仍由 writeExportFileExclusive 排他创建。
 */
export function uniqueExportFilePath(
  directory: string,
  fileName: string,
  exists: (candidate: string) => boolean = existsSync
): string {
  const extension = path.extname(fileName);
  const stem = fileName.slice(0, fileName.length - extension.length);
  let candidate = path.join(directory, fileName);
  for (let index = 2; exists(candidate); index += 1) {
    candidate = path.join(directory, `${stem} (${index})${extension}`);
  }
  return candidate;
}

/** 校验导出生成的 base64 确实是 .xlsx；不解析工作簿内容，写入前至少确认不是任意文件 */
export function decodeExportBase64(base64: string): Buffer | null {
  if (base64.length === 0 || base64.length > MAX_BASE64_LENGTH) {
    return null;
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    return null;
  }
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length < XLSX_SIGNATURE.length || buffer.length > MAX_EXPORT_BYTES) {
    return null;
  }
  return buffer.subarray(0, XLSX_SIGNATURE.length).equals(XLSX_SIGNATURE) ? buffer : null;
}

export interface ExportSavePayload {
  fileName: string;
  bytes: Buffer;
}

/** 主进程侧入参收窄：不接受路径，仅接受文件名与 base64 */
export function readExportSavePayload(value: unknown): ExportSavePayload | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const fileName = 'fileName' in value && typeof value.fileName === 'string' ? value.fileName : '';
  const base64 = 'base64' in value && typeof value.base64 === 'string' ? value.base64 : '';
  if (fileName.trim() === '') {
    return null;
  }
  const bytes = decodeExportBase64(base64);
  if (!bytes) {
    return null;
  }
  return { fileName: sanitizeExportFileName(fileName), bytes };
}

function isAlreadyExists(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'EEXIST';
}

/** 第 index 个候选路径：1 为原路径，之后依次为 `名称 (2).xlsx`、`名称 (3).xlsx`…… */
function candidatePath(targetPath: string, index: number): string {
  if (index === 1) {
    return targetPath;
  }
  const directory = path.dirname(targetPath);
  const fileName = path.basename(targetPath);
  const stem = fileName.slice(0, -XLSX_EXTENSION.length);
  return path.join(directory, `${stem} (${index})${XLSX_EXTENSION}`);
}

/**
 * 写失败时关闭句柄并删掉刚独占创建的文件，避免留下 0 字节或写了一半的 .xlsx。
 * 文件由本次调用以 wx 独占创建，失败清理不会影响其他人的文件。
 */
async function writeNewFile(
  filePath: string,
  handle: ExclusiveFileHandle,
  bytes: Buffer
): Promise<void> {
  try {
    await handle.writeFile(bytes);
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(filePath).catch(() => undefined);
    throw error;
  }
  try {
    await handle.close();
  } catch (error) {
    await unlink(filePath).catch(() => undefined);
    throw error;
  }
}

/**
 * 权威最终路径写入：先补齐 .xlsx，再以 wx 排他创建；目标已存在（含并发抢占）时
 * 自动改用 `名称 (2).xlsx` 等新名称，任何已有文件都保持原样。
 */
export async function writeExportFileExclusive(
  targetPath: string,
  bytes: Buffer,
  openExclusive: OpenExclusiveFile = (filePath) => open(filePath, 'wx')
): Promise<ExportFileWriteResult> {
  const finalPath = targetPath.toLowerCase().endsWith(XLSX_EXTENSION)
    ? targetPath
    : `${targetPath}${XLSX_EXTENSION}`;

  for (let index = 1; index <= MAX_FILE_CANDIDATES; index += 1) {
    const candidate = candidatePath(finalPath, index);
    let handle: ExclusiveFileHandle;
    try {
      handle = await openExclusive(candidate);
    } catch (error) {
      if (isAlreadyExists(error)) {
        continue;
      }
      throw error;
    }
    await writeNewFile(candidate, handle, bytes);
    return {
      filePath: candidate,
      fileName: path.basename(candidate),
      renamed: candidate !== finalPath
    };
  }

  throw new ExportFileNameConflictError();
}
