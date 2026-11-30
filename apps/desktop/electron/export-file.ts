import { existsSync } from 'node:fs';
import path from 'node:path';

/** 单日流水工作簿远小于该上限；超限直接拒绝，避免主进程被大 payload 拖住 */
const MAX_EXPORT_BYTES = 64 * 1024 * 1024;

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
 * 仅用于另存对话框的默认值；用户仍可改到其他目录或显式确认覆盖。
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

/** 校验云端返回的 base64 确实是 .xlsx；不解析工作簿内容，写入前至少确认不是任意文件 */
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
