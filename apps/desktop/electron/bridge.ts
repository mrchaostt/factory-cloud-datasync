/**
 * Electron 主进程 / preload / 渲染进程共用的桥接契约。
 * 只放类型与通道常量，不依赖 electron，避免渲染进程打包时引入主进程代码。
 */

export type SessionRole = 'editor' | 'viewer';

export interface SessionUser {
  id: string;
  displayName: string;
  role: SessionRole;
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

export interface DesktopBridge {
  loadSession(): Promise<SessionLoadResult>;
  saveSession(session: SessionEnvelope): Promise<SessionSaveResult>;
  clearSession(): Promise<void>;
  getConfig(): Promise<DesktopConfig>;
  setConfig(patch: Partial<DesktopConfig>): Promise<ConfigSetResult>;
}

export const IPC_CHANNELS = {
  sessionLoad: 'desktop:session:load',
  sessionSave: 'desktop:session:save',
  sessionClear: 'desktop:session:clear',
  configGet: 'desktop:config:get',
  configSet: 'desktop:config:set'
} as const;