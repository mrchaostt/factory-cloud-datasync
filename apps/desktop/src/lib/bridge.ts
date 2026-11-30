import type {
  DesktopBridge,
  ExportSaveInput,
  ExportSaveResult,
  SessionEnvelope,
  SessionLoadResult,
  SessionSaveResult
} from '../../electron/bridge';
import { DEFAULT_API_BASE_URL } from './constants';

/** 浏览器预览没有 Electron 另存对话框，退回标准下载；不向页面暴露任何文件系统能力 */
function downloadInBrowser(input: ExportSaveInput): ExportSaveResult {
  const fileName = (input.fileName.split(/[\\/]/).pop() ?? '').trim() || '出入库流水.xlsx';
  if (typeof URL.createObjectURL !== 'function') {
    return { saved: false, canceled: false, message: '当前浏览器不支持下载文件。' };
  }
  try {
    const binary = atob(input.base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    const blob = new Blob([bytes], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName.toLowerCase().endsWith('.xlsx') ? fileName : `${fileName}.xlsx`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    return { saved: true, canceled: false, fileName: anchor.download };
  } catch {
    return { saved: false, canceled: false, message: '下载文件失败，请重试。' };
  }
}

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
    },
    async saveExport(input) {
      return downloadInBrowser(input);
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