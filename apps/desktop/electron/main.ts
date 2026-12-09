import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, safeStorage, session, shell } from 'electron';
import type { DesktopConfig } from './bridge';
import { IPC_CHANNELS } from './bridge';
import { ConfigStore } from './config-store';
import { MainSessionTracker, saveExportWithPermission } from './export-save';
import { OfflineStore } from './offline-store';
import { isSessionEnvelope, normalizeSessionEnvelope, SessionStore } from './token-store';

const isDev = !app.isPackaged;
// 固定应用名，保证 userData / 单实例 / Windows AppUserModelId 稳定
app.setName('FactoryMaterial');
let mainWindow: BrowserWindow | null = null;

function registerIpc(config: ConfigStore, tokens: SessionStore, offline: OfflineStore): void {
  /**
   * 主进程侧记录的当前登录会话：随 session:load / save / clear 更新。
   * 导出等敏感操作只用它向服务端二次确认角色（渲染进程传参不可信，本地缓存的角色也不可信）。
   * 会话同时绑定「登录那一刻的 API 地址」，之后 config:set 改地址不会改变校验目标。
   */
  const sessionTracker = new MainSessionTracker();

  ipcMain.handle(IPC_CHANNELS.sessionLoad, async () => {
    const opSeq = sessionTracker.beginSessionOp();
    const apiBaseUrl = config.get().apiBaseUrl;
    const stored = await tokens.load();
    if (stored) {
      sessionTracker.commitSession(opSeq, stored.token, apiBaseUrl);
    } else {
      sessionTracker.commitCleared(opSeq);
    }
    return {
      session: stored,
      encryptionAvailable: await tokens.isEncryptionAvailable()
    };
  });

  ipcMain.handle(IPC_CHANNELS.sessionSave, async (_event, value: unknown) => {
    const opSeq = sessionTracker.beginSessionOp();
    const apiBaseUrl = config.get().apiBaseUrl;
    const encryptionAvailable = await tokens.isEncryptionAvailable();
    if (!isSessionEnvelope(value)) {
      return { persisted: false, encryptionAvailable };
    }
    const normalized = normalizeSessionEnvelope(value);
    // 先校验 await 期间是否已被 session:clear 或更新的会话操作取代，避免迟到保存复活旧会话。
    // 同 token 重复保存（如仅刷新 displayName）不会把地址改绑到当前 config。
    if (!sessionTracker.commitSession(opSeq, normalized.token, apiBaseUrl)) {
      return { persisted: false, encryptionAvailable };
    }
    return {
      persisted: await tokens.save(normalized),
      encryptionAvailable
    };
  });

  ipcMain.handle(IPC_CHANNELS.sessionClear, () => {
    sessionTracker.clearSession();
    return tokens.clear();
  });

  ipcMain.handle(IPC_CHANNELS.configGet, () => config.get());

  ipcMain.handle(IPC_CHANNELS.configSet, (_event, patch: Partial<DesktopConfig>) => {
    try {
      return { ok: true, config: config.save(patch ?? {}) };
    } catch (error) {
      return {
        ok: false,
        config: config.get(),
        message: error instanceof Error ? error.message : '保存连接设置失败。'
      };
    }
  });

  // 离线账本与主数据缓存只读写 userData 下的固定文件；路径由主进程决定，渲染进程不能指定。
  ipcMain.handle(IPC_CHANNELS.syncJournalLoad, () => offline.loadSyncJournal());

  ipcMain.handle(IPC_CHANNELS.syncJournalSave, (_event, entries: unknown) => {
    offline.saveSyncJournal(entries);
  });

  ipcMain.handle(IPC_CHANNELS.masterCacheLoad, () => offline.loadMasterCache());

  ipcMain.handle(IPC_CHANNELS.masterCacheSave, (_event, cache: unknown) => {
    offline.saveMasterCache(cache);
  });

  // 本地离线数据目录固定是 userData；渲染进程只能读取路径或请求系统打开，不能指定目录。
  ipcMain.handle(IPC_CHANNELS.offlineDataDirGet, () => app.getPath('userData'));

  ipcMain.handle(IPC_CHANNELS.offlineDataDirOpen, async () => {
    const userDataDir = app.getPath('userData');
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
    } catch (error) {
      return {
        ok: false,
        path: userDataDir,
        message: error instanceof Error ? error.message : '无法创建本地数据目录。'
      };
    }
    const message = await shell.openPath(userDataDir);
    return { ok: message === '', path: userDataDir, message: message || undefined };
  });

  // 导出文件只走「用户选择位置的另存对话框」：渲染进程既拿不到 fs，也不能指定路径。
  // 落盘由主进程排他新建，目标已存在时自动改名，绝不覆盖任何已有文件。
  // 职工产量导出要求管理角色：是否要求由主进程按实际工作簿字节独立判定，
  // 角色校验只用主进程记录的 token 问服务端，对话框前后各一次，权限被收回时绝不写盘。
  ipcMain.handle(IPC_CHANNELS.saveExport, async (_event, value: unknown) =>
    saveExportWithPermission(value, {
      verifyManager: () => sessionTracker.verifyManager(),
      defaultDirectory: () => app.getPath('documents'),
      showSaveDialog: (options) =>
        mainWindow
          ? dialog.showSaveDialog(mainWindow, options)
          : dialog.showSaveDialog(options)
    })
  );
}

function resolveAppIconPath(): string | undefined {
  const candidates = [
    path.join(__dirname, '..', 'renderer', 'app-icon.png'),
    path.join(__dirname, '..', '..', 'public', 'app-icon.png'),
    path.join(__dirname, '..', '..', 'build', 'icon.png')
  ];
  return candidates.find((candidate) => fs.existsSync(candidate));
}

function createWindow(): void {
  const appIconPath = resolveAppIconPath();
  if (process.platform === 'darwin' && appIconPath) {
    app.dock?.setIcon(appIconPath);
  }
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    backgroundColor: '#faf9f5',
    title: '工厂物料入出库管理',
    ...(appIconPath ? { icon: appIconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const allowed = isDev ? /^http:\/\/localhost:5173\//.test(url) : url.startsWith('file://');
    if (!allowed) {
      event.preventDefault();
    }
  });

  if (process.platform !== 'darwin') {
    mainWindow.setMenuBarVisibility(false);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (isDev && devServerUrl) {
    void mainWindow.loadURL(devServerUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  void app.whenReady().then(() => {
    app.setAppUserModelId('com.factorycloud.datasync.desktop');

    const userDataDir = app.getPath('userData');
    const config = new ConfigStore(path.join(userDataDir, 'config.json'), process.env.API_BASE_URL);
    const tokens = new SessionStore(path.join(userDataDir, 'session.bin'), safeStorage);
    // 启动即建立空账本/缓存文件，离线提交前落盘路径一定存在
    const offline = new OfflineStore(userDataDir);
    offline.initialize();

    registerIpc(config, tokens, offline);

    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
      callback(false);
    });

    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}