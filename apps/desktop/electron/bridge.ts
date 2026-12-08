/**
 * Electron 主进程 / preload / 渲染进程共用的桥接契约。
 * 只放类型与通道常量，不依赖 electron，避免渲染进程打包时引入主进程代码。
 */

/** 登录态角色：与 shared 的 Role 保持一致（boss 为唯一老板账号） */
export type SessionRole = 'boss' | 'admin' | 'logger';

/** 登录态里的细粒度权限码：与 shared 的 Permission 保持一致 */
export type SessionPermission = 'movements:write' | 'workers:manage';

export interface SessionUser {
  id: string;
  /** 登录账号名；`GET /auth/me` 返回后回写，历史会话可能缺省 */
  username?: string;
  displayName: string;
  role: SessionRole;
  /** 细粒度权限；boss / admin 恒为全部权限，旧版会话缺省时按角色归一化 */
  permissions: SessionPermission[];
}

/** 加密落盘的登录态：token 与用户信息一起存，重启后无需再次请求用户资料。 */
export interface SessionEnvelope {
  token: string;
  user: SessionUser;
}

export interface DesktopConfig {
  apiBaseUrl: string;
}

export interface SessionLoadResult {
  session: SessionEnvelope | null;
  /** false 时主进程不会把 token 写入磁盘 */
  encryptionAvailable: boolean;
}

export interface SessionSaveResult {
  persisted: boolean;
  encryptionAvailable: boolean;
}

export interface ConfigSetResult {
  ok: boolean;
  config: DesktopConfig;
  message?: string;
}

/** 渲染进程只提交工作簿字节和文件名，实际路径由主进程的另存对话框决定 */
export interface ExportSaveInput {
  fileName: string;
  base64: string;
  /**
   * 仅管理角色（boss / admin）可保存的导出：主进程在弹出另存对话框前，
   * 以及真正落盘前（对话框可能长时间打开）各校验一次当前会话角色。
   */
  requireManager?: boolean;
}

export interface ExportSaveResult {
  saved: boolean;
  /** 用户关闭了另存对话框 */
  canceled?: boolean;
  fileName?: string;
  filePath?: string;
  /** 目标已有同名文件，实际保存到了自动编号的新文件（旧文件未改动） */
  renamed?: boolean;
  message?: string;
}

/** 打开本地离线数据目录的结果；path 为实际尝试打开的目录 */
export interface OpenOfflineDataDirResult {
  ok: boolean;
  path?: string;
  message?: string;
}

/** 本地同步账本条目状态：pending 待推送、synced 已入账留底、failed 需人工处理 */
export type SyncJournalStatus = 'pending' | 'synced' | 'failed';

/** 账本里的一条物料明细；quantity / weightKg 保持三位小数的十进制字符串 */
export interface SyncJournalItem {
  materialId: string;
  materialName: string;
  quantity: string;
  weightKg: string;
}

/** sync-journal.json 的条目：离线提交先预写本地，再按 clientRequestId 幂等推送 */
export interface SyncJournalEntry {
  clientRequestId: string;
  createdAt: string;
  updatedAt: string;
  status: SyncJournalStatus;
  direction: 'in' | 'out';
  occurredOn: string;
  workerId: string | null;
  workerName: string | null;
  destination: string | null;
  items: SyncJournalItem[];
  errorCode: string | null;
  errorMessage: string | null;
  syncedIds: string[];
}

/** master-cache.json：离线可用的主数据快照，updatedAt 为 null 表示尚未缓存 */
export interface MasterCacheSnapshot {
  materials: Array<{ id: string; name: string }>;
  quickIn: Array<{ id: string; name: string }>;
  quickOut: Array<{ id: string; name: string }>;
  workers: Array<{
    id: string;
    name: string;
    phone: string | null;
    active: boolean;
    createdAt: string;
    updatedAt: string;
    deactivatedAt: string | null;
  }>;
  updatedAt: string | null;
}

export interface DesktopBridge {
  loadSession(): Promise<SessionLoadResult>;
  saveSession(session: SessionEnvelope): Promise<SessionSaveResult>;
  clearSession(): Promise<void>;
  getConfig(): Promise<DesktopConfig>;
  setConfig(patch: Partial<DesktopConfig>): Promise<ConfigSetResult>;
  saveExport(input: ExportSaveInput): Promise<ExportSaveResult>;
  /**
   * 本地离线持久化。设为可选：浏览器预览与既有单测的手写 mock 没有这几项，
   * 调用方统一用 src/lib/bridge 的读写辅助做内存降级。
   */
  loadSyncJournal?(): Promise<SyncJournalEntry[]>;
  saveSyncJournal?(entries: SyncJournalEntry[]): Promise<void>;
  loadMasterCache?(): Promise<MasterCacheSnapshot | null>;
  saveMasterCache?(cache: MasterCacheSnapshot): Promise<void>;
  /**
   * 本地离线数据目录（sync-journal.json / master-cache.json 所在目录）。
   * 同样设为可选：浏览器预览与既有单测 mock 未实现时由 src/lib/bridge 降级。
   */
  getOfflineDataDir?(): Promise<string | null>;
  openOfflineDataDir?(): Promise<OpenOfflineDataDirResult>;
}

export const IPC_CHANNELS = {
  sessionLoad: 'desktop:session:load',
  sessionSave: 'desktop:session:save',
  sessionClear: 'desktop:session:clear',
  configGet: 'desktop:config:get',
  configSet: 'desktop:config:set',
  saveExport: 'desktop:export:save',
  syncJournalLoad: 'desktop:sync-journal:load',
  syncJournalSave: 'desktop:sync-journal:save',
  masterCacheLoad: 'desktop:master-cache:load',
  masterCacheSave: 'desktop:master-cache:save',
  offlineDataDirGet: 'desktop:offline-data-dir:get',
  offlineDataDirOpen: 'desktop:offline-data-dir:open'
} as const;