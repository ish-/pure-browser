import { contextBridge, ipcRenderer } from 'electron';
import type { TitleBarAction } from '../main/windowControls';

/**
 * Preload of the window's own webContents, which hosts the title bar strip
 * (src/main/windowControls.ts) while window controls are shown. Exposes only
 * the strip's button clicks; main accepts them from that webContents alone.
 */
contextBridge.exposeInMainWorld('titleBar', {
  action: (action: TitleBarAction) => ipcRenderer.send('titlebar:action', action),
});
