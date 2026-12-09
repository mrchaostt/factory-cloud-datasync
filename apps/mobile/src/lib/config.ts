export const DEFAULT_API_BASE_URL =
  'https://tzjs-psj-d5gksdxq46f4b4aa9-1546997592.ap-shanghai.app.tcloudbase.com/material-api';

export const API_TIMEOUT_MS = 15_000;

/**
 * 依次取第一个合法的 http(s) 地址；非法或缺失时回落到 Android 模拟器宿主机地址。
 * 末尾斜杠归一化，避免拼出 `//movements`。
 */
export function pickApiBaseUrl(candidates: Array<string | undefined>): string {
  for (const candidate of candidates) {
    const value = candidate?.trim();
    if (value !== undefined && value.length > 0 && /^https?:\/\//i.test(value)) {
      return value.replace(/\/+$/, '');
    }
  }
  return DEFAULT_API_BASE_URL;
}