import { isValidBusinessDate } from './businessDate';

/** Android / Windows 文件名保留字符、路径分隔符与控制字符 */
const UNSAFE_FILE_NAME = /[\u0000-\u001f\u007f/\\:*?"<>|]/g;
const MAX_STEM_LENGTH = 80;

/**
 * 服务端文件名只作为建议名：取 basename、去危险字符、强制 .xlsx，
 * 空名或异常名回落到 movements-<业务日>.xlsx。
 */
export function buildExportFileName(serverFileName: string, occurredOn: string): string {
  const baseName = serverFileName.split(/[\\/]/).pop() ?? '';
  const withoutExtension = baseName.replace(/\.(xlsx|xls)$/i, '');
  let stem = withoutExtension
    .replace(UNSAFE_FILE_NAME, '_')
    .replace(/[. ]+$/g, '')
    .trim();

  if (stem.length > MAX_STEM_LENGTH) {
    stem = stem.slice(0, MAX_STEM_LENGTH).trim();
  }

  if (stem.length === 0 || /^\.+$/.test(stem)) {
    const suffix = isValidBusinessDate(occurredOn) ? occurredOn : 'export';
    stem = `movements-${suffix}`;
  }

  return `${stem}.xlsx`;
}
