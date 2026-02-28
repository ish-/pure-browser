import { app, BrowserWindow, WebContentsView, screen, Menu, MenuItemConstructorOptions } from 'electron';
import * as path from 'path';
import { TabManager } from './TabManager';

let mainWindow: BrowserWindow | null = null;
let uiView: WebContentsView | null = null;
let tabManager: TabManager | null = null;

import { globalShortcut } from 'electron';

const isDev = process.env.NODE_ENV !== 'production';

function registerShortcuts(manager: TabManager) {
  globalShortcut.unregisterAll(); // Clear any existing
  globalShortcut.register('CommandOrControl+T', () => {
    console.log('[GlobalShortcut] Cmd+T pressed');
    manager.showOmnibar('new-tab');
  });
  
  globalShortcut.register('CommandOrControl+L', () => {
    console.log('[GlobalShortcut] Cmd+L pressed');
    manager.showOmnibar('current-tab');
  });
  
  globalShortcut.register('CommandOrControl+P', () => {
    console.log('[GlobalShortcut] Cmd+P pressed');
    manager.showTabSwitcher();
  });
  
  globalShortcut.register('Control+Tab', () => {
    console.log('[GlobalShortcut] Ctrl+Tab pressed');
    manager.handleTabNavigate('next');
  });

  globalShortcut.register('Control+Shift+Tab', () => {
    console.log('[GlobalShortcut] Ctrl+Shift+Tab pressed');
    manager.handleTabNavigate('prev');
  });

  globalShortcut.register('CommandOrControl+Tab', () => {
    console.log('[GlobalShortcut] Cmd+Tab pressed');
    manager.handleTabNavigate('next');
  });

  globalShortcut.register('CommandOrControl+Shift+Tab', () => {
    console.log('[GlobalShortcut] Cmd+Shift+Tab pressed');
    manager.handleTabNavigate('prev');
  });
  
  globalShortcut.register('CommandOrControl+W', () => {
    console.log('[GlobalShortcut] Cmd+W pressed');
    manager.closeCurrentTab();
  });
}

function unregisterShortcuts() {
  globalShortcut.unregisterAll();
}

function createWindow() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;

  mainWindow = new BrowserWindow({
    width: Math.floor(width * 0.8),
    height: Math.floor(height * 0.8),
    frame: false,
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
  
  // Initialize Tab Manager (will handle bounds automatically)
  tabManager = new TabManager(mainWindow, uiView);
  
  app.on('browser-window-focus', () => {
    if (tabManager) registerShortcuts(tabManager);
  });
  
  app.on('browser-window-blur', () => {
    unregisterShortcuts();
  });

  // Load the SolidJS UI
  if (isDev) {
    uiView.webContents.loadURL('http://localhost:5173');
    uiView.webContents.openDevTools({ mode: 'detach' });
  } else {
    uiView.webContents.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
    uiView = null;
    tabManager = null;
    globalShortcut.unregisterAll();
  });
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
