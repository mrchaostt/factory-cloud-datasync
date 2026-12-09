import fs from 'node:fs';
import path from 'node:path';
import type { DesktopConfig } from './bridge';

export const DEFAULT_API_BASE_URL =
  'https://tzjs-psj-d5gksdxq46f4b4aa9-1546997592.ap-shanghai.app.tcloudbase.com/material-api';

const LEGACY_DEV_API_BASE_URL =
  'https://handsome-coral-d3gfzgcs3fa4cb26c-1542663628.ap-shanghai.app.tcloudbase.com/material-api';

/** API_BASE_URL 的运行期配置：环境变量 → config.json → 默认值。 */
export class ConfigStore {
  readonly #filePath: string;
  readonly #envBaseUrl: string | undefined;

  constructor(filePath: string, envBaseUrl?: string) {
    this.#filePath = filePath;
    this.#envBaseUrl = envBaseUrl;
  }

  get(): DesktopConfig {
    const fromEnv = normalizeBaseUrl(this.#envBaseUrl);
    if (fromEnv) {
      return { apiBaseUrl: fromEnv };
    }
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.#filePath, 'utf8'));
      const parsed = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
      const fromFile = normalizeBaseUrl(parsed.apiBaseUrl);
      if (fromFile) {
        if (fromFile === LEGACY_DEV_API_BASE_URL) {
          return { apiBaseUrl: DEFAULT_API_BASE_URL };
        }
        return { apiBaseUrl: fromFile };
      }
    } catch {
      /* 没有配置文件或内容损坏时回落默认值 */
    }
    return { apiBaseUrl: DEFAULT_API_BASE_URL };
  }

  /** 校验失败抛 Error（供 IPC 转成用户可读提示） */
  save(patch: Partial<DesktopConfig>): DesktopConfig {
    if (patch.apiBaseUrl === undefined) {
      return this.get();
    }
    const apiBaseUrl = normalizeBaseUrl(patch.apiBaseUrl);
    if (!apiBaseUrl) {
      throw new Error('API 地址必须以 http:// 或 https:// 开头，例如 http://127.0.0.1:3000。');
    }
    if (this.#envBaseUrl && normalizeBaseUrl(this.#envBaseUrl)) {
      throw new Error('当前 API 地址由环境变量 API_BASE_URL 指定，不能在应用内修改。');
    }
    fs.mkdirSync(path.dirname(this.#filePath), { recursive: true });
    fs.writeFileSync(this.#filePath, `${JSON.stringify({ apiBaseUrl }, null, 2)}\n`, {
      mode: 0o600
    });
    return { apiBaseUrl };
  }
}

export function normalizeBaseUrl(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s]+$/i.test(trimmed)) {
    return null;
  }
  try {
    const url = new URL(trimmed);
    return url.host ? trimmed : null;
  } catch {
    return null;
  }
}