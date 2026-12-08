import type {
  DesktopBridge,
  ExportSaveInput,
  ExportSaveResult,
  MasterCacheSnapshot,
  OpenOfflineDataDirResult,
  SessionEnvelope,
  SessionLoadResult,
  SessionSaveResult,
  SyncJournalEntry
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

/** 浏览器预览与单测里没有磁盘：账本和主数据缓存只留在内存 */
let memoryJournal: SyncJournalEntry[] = [];
let memoryMasterCache: MasterCacheSnapshot | null = null;

/** 浏览器/内存模式无法定位也无法打开本地目录，统一用这句提示 */
const BROWSER_OPEN_DATA_DIR_NOTICE = '仅桌面客户端支持直接打开本地文件夹。';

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
    },
    async loadSyncJournal() {
      return cloneJson(memoryJournal);
    },
    async saveSyncJournal(entries) {
      memoryJournal = cloneJson(entries);
    },
    async loadMasterCache() {
      return memoryMasterCache === null ? null : cloneJson(memoryMasterCache);
    },
    async saveMasterCache(cache) {
      memoryMasterCache = cloneJson(cache);
    },
    async getOfflineDataDir() {
      return null;
    },
    async openOfflineDataDir() {
      return { ok: false, message: BROWSER_OPEN_DATA_DIR_NOTICE };
    }
  };
}

/** 账本条目都是纯 JSON，用序列化隔离调用方与内存态，避免互相改写 */
function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const memoryBridge = createMemoryBridge();

export function getDesktopBridge(): DesktopBridge {
  return window.desktopBridge ?? memoryBridge;
}

/**
 * 以下四个读写辅助统一处理「Electron 提供 / mock 未实现」两种情况：
 * DesktopBridge 上的方法是可选的（既有单测 mock 未补齐），缺失时退化为内存实现。
 */
export async function loadSyncJournal(override?: DesktopBridge): Promise<SyncJournalEntry[]> {
  const bridge = override ?? getDesktopBridge();
  if (bridge.loadSyncJournal) {
    return bridge.loadSyncJournal();
  }
  return cloneJson(memoryJournal);
}

export async function saveSyncJournal(
  entries: SyncJournalEntry[],
  override?: DesktopBridge
): Promise<void> {
  const bridge = override ?? getDesktopBridge();
  if (bridge.saveSyncJournal) {
    await bridge.saveSyncJournal(entries);
    return;
  }
  memoryJournal = cloneJson(entries);
}

export async function loadMasterCache(override?: DesktopBridge): Promise<MasterCacheSnapshot | null> {
  const bridge = override ?? getDesktopBridge();
  if (bridge.loadMasterCache) {
    return bridge.loadMasterCache();
  }
  return memoryMasterCache === null ? null : cloneJson(memoryMasterCache);
}

export async function saveMasterCache(
  cache: MasterCacheSnapshot,
  override?: DesktopBridge
): Promise<void> {
  const bridge = override ?? getDesktopBridge();
  if (bridge.saveMasterCache) {
    await bridge.saveMasterCache(cache);
    return;
  }
  memoryMasterCache = cloneJson(cache);
}

/** 读取本地离线数据目录；浏览器/测试环境没有磁盘，返回 null */
export async function getOfflineDataDir(override?: DesktopBridge): Promise<string | null> {
  const bridge = override ?? getDesktopBridge();
  if (bridge.getOfflineDataDir) {
    return bridge.getOfflineDataDir();
  }
  return null;
}

/** 请求系统打开本地离线数据目录；浏览器/测试环境直接返回不可用提示 */
export async function openOfflineDataDir(
  override?: DesktopBridge
): Promise<OpenOfflineDataDirResult> {
  const bridge = override ?? getDesktopBridge();
  if (bridge.openOfflineDataDir) {
    return bridge.openOfflineDataDir();
  }
  return { ok: false, message: BROWSER_OPEN_DATA_DIR_NOTICE };
}

/** 浏览器/测试环境与「安全存储不可用」共用同一句提示 */
export const SECURE_STORAGE_NOTICE =
  '系统安全存储不可用：本次登录状态仅保存在内存，关闭应用后需要重新登录。';