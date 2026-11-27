import type {
  DesktopBridge,
  SessionEnvelope,
  SessionLoadResult,
  SessionSaveResult
} from '../../electron/bridge';
import { DEFAULT_API_BASE_URL } from './constants';

/**
 * 浏览器预览与单元测试没有 preload：给一个内存实现，
 * 并且 encryptionAvailable 恒为 false（与 safeStorage 不可用时的降级口径一致，绝不落盘）。
 */
function createMemoryBridge(): DesktopBridge {
  let session: SessionEnvelope | null = null;
  let config = { apiBaseUrl: DEFAULT_API_BASE_URL };
  return {
    async loadSession(): Promise<SessionLoadResult> {
      return { session, encryptionAvailable: false };
    },
    async saveSession(next: SessionEnvelope): Promise<SessionSaveResult> {
      session = next;
      return { persisted: false, encryptionAvailable: false };
    },
    async clearSession(): Promise<void> {
      session = null;
    },
    async getConfig() {
      return config;
    },
    async setConfig(patch) {
      if (patch.apiBaseUrl !== undefined) {
        config = { apiBaseUrl: patch.apiBaseUrl.trim().replace(/\/+$/, '') };
      }
      return { ok: true, config };
    }
  };
}

const memoryBridge = createMemoryBridge();

export function getDesktopBridge(): DesktopBridge {
  return window.desktopBridge ?? memoryBridge;
}

/** 浏览器/测试环境与「安全存储不可用」共用同一句提示 */
export const SECURE_STORAGE_NOTICE =
  '系统安全存储不可用：本次登录状态仅保存在内存，关闭应用后需要重新登录。';