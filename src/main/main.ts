import { app, BrowserWindow, WebContentsView, screen, Menu, MenuItemConstructorOptions } from 'electron';
import * as path from 'path';
import { TabManager } from './TabManager';

let mainWindow: BrowserWindow | null = null;
let uiView: WebContentsView | null = null;
let tabManager: TabManager | null = null;

import { globalShortcut } from 'electron';

const isDev = process.env.NODE_ENV !== 'production';

function setupShortcuts(manager: TabManager) {
  globalShortcut.register('CommandOrControl+T', () => {
    console.log('[GlobalShortcut] Cmd+T pressed');
    manager.showOmnibar();
  });
  
  globalShortcut.register('CommandOrControl+P', () => {
    console.log('[GlobalShortcut] Cmd+P pressed');
    manager.showTabSwitcher();
  });
  
  globalShortcut.register('Control+Tab', () => {
    console.log('[GlobalShortcut] Ctrl+Tab pressed');
    manager.showTabSwitcher();
  });
  
  globalShortcut.register('CommandOrControl+W', () => {
    console.log('[GlobalShortcut] Cmd+W pressed');
    manager.closeCurrentTab();
  });
  
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
  });
}

function createWindow() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;

  mainWindow = new BrowserWindow({
    width: Math.floor(width * 0.8),
    height: Math.floor(height * 0.8),
    titleBarStyle: 'hidden',
    transparent: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  // Setup the UI Overlay
  uiView = new WebContentsView({
    webPreferences: {
      transparent: true,
      preload: path.join(__dirname, '../preload/preload-ui.js'),
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  mainWindow.contentView.addChildView(uiView);
  
  uiView.webContents.on('console-message', (event, level, message, line, sourceId) => {
    console.log(`[UI Renderer] ${message} (line ${line})`);
  });
  
  // Make UI view fill the entire window
  const updateBounds = () => {
    if (mainWindow && uiView) {
      uiView.setBounds({ x: 0, y: 0, width: mainWindow.getBounds().width, height: mainWindow.getBounds().height });
    }
  };
  mainWindow.on('resize', updateBounds);
  updateBounds();
  
  // Initialize Tab Manager
  tabManager = new TabManager(mainWindow, uiView);
  setupShortcuts(tabManager);

  // Load the SolidJS UI
  if (isDev) {
    uiView.webContents.loadURL('http://localhost:5173');
    uiView.webContents.openDevTools({ mode: 'detach' });
  } else {
    uiView.webContents.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
}

app.whenReady().then(() => {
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
