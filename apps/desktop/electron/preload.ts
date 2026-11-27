import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge, SessionEnvelope } from './bridge';

// sandbox: true 的 preload 不能 require 本地模块，通道常量在此内联
const CHANNELS = {
  sessionLoad: 'desktop:session:load',
  sessionSave: 'desktop:session:save',
  sessionClear: 'desktop:session:clear',
  configGet: 'desktop:config:get',
  configSet: 'desktop:config:set'
} as const;

const bridge: DesktopBridge = {
  loadSession: () => ipcRenderer.invoke(CHANNELS.sessionLoad),
  saveSession: (session: SessionEnvelope) => ipcRenderer.invoke(CHANNELS.sessionSave, session),
  clearSession: () => ipcRenderer.invoke(CHANNELS.sessionClear),
  getConfig: () => ipcRenderer.invoke(CHANNELS.configGet),
  setConfig: (patch) => ipcRenderer.invoke(CHANNELS.configSet, patch)
};

contextBridge.exposeInMainWorld('desktopBridge', bridge);