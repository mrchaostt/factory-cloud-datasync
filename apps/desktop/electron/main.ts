import path from 'node:path';
import { app, BrowserWindow, ipcMain, safeStorage, session } from 'electron';
import type { DesktopConfig } from './bridge';
import { IPC_CHANNELS } from './bridge';
import { ConfigStore } from './config-store';
import { isSessionEnvelope, SessionStore } from './token-store';

const isDev = !app.isPackaged;
// 固定应用名，保证 userData / 单实例 / Windows AppUserModelId 稳定
app.setName('FactoryMaterial');
let mainWindow: BrowserWindow | null = null;

function registerIpc(config: ConfigStore, tokens: SessionStore): void {
  ipcMain.handle(IPC_CHANNELS.sessionLoad, async () => ({
    session: await tokens.load(),
    encryptionAvailable: await tokens.isEncryptionAvailable()
  }));

  ipcMain.handle(IPC_CHANNELS.sessionSave, async (_event, value: unknown) => {
    const encryptionAvailable = await tokens.isEncryptionAvailable();
    if (!isSessionEnvelope(value)) {
      return { persisted: false, encryptionAvailable };
    }
    return {
      persisted: await tokens.save(value),
      encryptionAvailable
    };
  });

  ipcMain.handle(IPC_CHANNELS.sessionClear, () => {
    tokens.clear();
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
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    backgroundColor: '#e8ecf0',
    title: '工厂物料入出库管理',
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

    registerIpc(config, tokens);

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