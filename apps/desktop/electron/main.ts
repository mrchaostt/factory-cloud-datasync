import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, safeStorage, session } from 'electron';
import type { DesktopConfig } from './bridge';
import { IPC_CHANNELS } from './bridge';
import { ConfigStore } from './config-store';
import {
  ExportFileNameConflictError,
  readExportSavePayload,
  uniqueExportFilePath,
  writeExportFileExclusive
} from './export-file';
import { OfflineStore } from './offline-store';
import { isSessionEnvelope, SessionStore } from './token-store';

const isDev = !app.isPackaged;
// 固定应用名，保证 userData / 单实例 / Windows AppUserModelId 稳定
app.setName('FactoryMaterial');
let mainWindow: BrowserWindow | null = null;

function registerIpc(config: ConfigStore, tokens: SessionStore, offline: OfflineStore): void {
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

  // 离线账本与主数据缓存只读写 userData 下的固定文件；路径由主进程决定，渲染进程不能指定。
  ipcMain.handle(IPC_CHANNELS.syncJournalLoad, () => offline.loadSyncJournal());

  ipcMain.handle(IPC_CHANNELS.syncJournalSave, (_event, entries: unknown) => {
    offline.saveSyncJournal(entries);
  });

  ipcMain.handle(IPC_CHANNELS.masterCacheLoad, () => offline.loadMasterCache());

  ipcMain.handle(IPC_CHANNELS.masterCacheSave, (_event, cache: unknown) => {
    offline.saveMasterCache(cache);
  });

  // 导出文件只走「用户选择位置的另存对话框」：渲染进程既拿不到 fs，也不能指定路径。
  // 落盘由主进程排他新建，目标已存在时自动改名，绝不覆盖任何已有文件。
  ipcMain.handle(IPC_CHANNELS.saveExport, async (_event, value: unknown) => {
    const payload = readExportSavePayload(value);
    if (!payload) {
      return { saved: false, canceled: false, message: '导出文件数据无效，请重新生成。' };
    }
    const options = {
      title: '保存出入库流水',
      defaultPath: uniqueExportFilePath(app.getPath('documents'), payload.fileName),
      buttonLabel: '保存',
      filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
      properties: ['createDirectory' as const]
    };
    const selection = mainWindow
      ? await dialog.showSaveDialog(mainWindow, options)
      : await dialog.showSaveDialog(options);
    if (selection.canceled || !selection.filePath) {
      return { saved: false, canceled: true };
    }
    try {
      const written = await writeExportFileExclusive(selection.filePath, payload.bytes);
      return {
        saved: true,
        canceled: false,
        fileName: written.fileName,
        filePath: written.filePath,
        renamed: written.renamed
      };
    } catch (error) {
      return {
        saved: false,
        canceled: false,
        message:
          error instanceof ExportFileNameConflictError
            ? error.message
            : '写入文件失败，请确认目标位置可写后重试。'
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