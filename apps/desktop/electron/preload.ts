import { contextBridge, ipcRenderer } from 'electron';
import type {
  DesktopBridge,
  ExportSaveInput,
  MasterCacheSnapshot,
  SessionEnvelope,
  SyncJournalEntry
} from './bridge';

// sandbox: true 的 preload 不能 require 本地模块，通道常量在此内联
const CHANNELS = {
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

const bridge: DesktopBridge = {
  loadSession: () => ipcRenderer.invoke(CHANNELS.sessionLoad),
  saveSession: (session: SessionEnvelope) => ipcRenderer.invoke(CHANNELS.sessionSave, session),
  clearSession: () => ipcRenderer.invoke(CHANNELS.sessionClear),
  getConfig: () => ipcRenderer.invoke(CHANNELS.configGet),
  setConfig: (patch) => ipcRenderer.invoke(CHANNELS.configSet, patch),
  saveExport: (input: ExportSaveInput) => ipcRenderer.invoke(CHANNELS.saveExport, input),
  loadSyncJournal: () => ipcRenderer.invoke(CHANNELS.syncJournalLoad),
  saveSyncJournal: (entries: SyncJournalEntry[]) =>
    ipcRenderer.invoke(CHANNELS.syncJournalSave, entries),
  loadMasterCache: () => ipcRenderer.invoke(CHANNELS.masterCacheLoad),
  saveMasterCache: (cache: MasterCacheSnapshot) =>
    ipcRenderer.invoke(CHANNELS.masterCacheSave, cache),
  getOfflineDataDir: () => ipcRenderer.invoke(CHANNELS.offlineDataDirGet),
  openOfflineDataDir: () => ipcRenderer.invoke(CHANNELS.offlineDataDirOpen)
};

contextBridge.exposeInMainWorld('desktopBridge', bridge);
