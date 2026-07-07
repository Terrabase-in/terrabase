import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { app, BrowserWindow, ipcMain, shell } from 'electron';
import * as bridge from './bridge';
import type { AnalyzeOpts } from '../shared/api';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Electron main process. Owns the window and maps IPC channels onto the engine
 * bridge. Diagnostics go to stderr; the renderer has no Node access and reaches
 * the engine only through the named channels registered here.
 */

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: '#0e1116',
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: join(__dirname, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.once('ready-to-show', () => win.show());

  // Open external links in the OS browser, never in-app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

function registerIpc(): void {
  ipcMain.handle('getConfig', () => bridge.getConfig());
  ipcMain.handle('analyze', (_e, sql: string, opts?: AnalyzeOpts) => bridge.analyzeSql(sql, opts));
  ipcMain.handle('propose', (_e, sql: string, opts?: AnalyzeOpts) => bridge.propose(sql, opts));
  ipcMain.handle('testConnection', () => bridge.testConnection());
  ipcMain.handle('listLedger', () => bridge.listLedger());
  ipcMain.handle('discover', (_e, root?: string) => bridge.discover(root));
  ipcMain.handle('connect', (_e, id: string) => bridge.connect(id));
  ipcMain.handle('activeConnection', () => bridge.activeConnection());
  ipcMain.handle('draft', (_e, intent: string, pgVersion?: number) =>
    bridge.draftSql(intent, pgVersion),
  );
  ipcMain.handle('listActivity', () => bridge.listActivity());
}

app.whenReady().then(() => {
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
  console.error('[terrabase-desktop] ready.');
}, (err: unknown) => {
  console.error('[terrabase-desktop] failed to start:', err);
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
