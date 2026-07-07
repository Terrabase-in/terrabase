import { contextBridge, ipcRenderer } from 'electron';
import type { AnalyzeOpts, TerrabaseApi } from '../shared/api';

/**
 * Preload: the only bridge between the sandboxed renderer and the main process.
 * Exposes a small, typed, allow-listed API on `window.terrabase`. No Node
 * primitives are handed to the renderer — every call is a named IPC invoke.
 */
const api: TerrabaseApi = {
  getConfig: () => ipcRenderer.invoke('getConfig'),
  analyze: (sql: string, opts?: AnalyzeOpts) => ipcRenderer.invoke('analyze', sql, opts),
  propose: (sql: string, opts?: AnalyzeOpts) => ipcRenderer.invoke('propose', sql, opts),
  testConnection: () => ipcRenderer.invoke('testConnection'),
  listLedger: () => ipcRenderer.invoke('listLedger'),
  discover: (root?: string) => ipcRenderer.invoke('discover', root),
  connect: (id: string) => ipcRenderer.invoke('connect', id),
  activeConnection: () => ipcRenderer.invoke('activeConnection'),
  draft: (intent: string, pgVersion?: number) => ipcRenderer.invoke('draft', intent, pgVersion),
  listActivity: () => ipcRenderer.invoke('listActivity'),
};

contextBridge.exposeInMainWorld('terrabase', api);
