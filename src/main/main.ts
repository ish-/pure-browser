import { app, BrowserWindow, WebContentsView, screen, ipcMain, globalShortcut } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { TabManager, TabManagerState } from './TabManager';

interface WindowState extends TabManagerState {
  bounds: Electron.Rectangle;
}

interface SessionData {
  windows: WindowState[];
}

const SESSION_FILE = path.join(app.getPath('userData'), 'session.json');
const windowManagers = new Map<number, TabManager>();
let isQuitting = false;

function saveSession() {
  if (isQuitting) return;
  
  const windowsState: WindowState[] = [];
  for (const [windowId, manager] of windowManagers.entries()) {
    const window = BrowserWindow.fromId(windowId);
    if (window && !window.isDestroyed()) {
      windowsState.push({
        ...manager.getState(),
        bounds: window.getBounds()
      });
    }
  }

  const data: SessionData = { windows: windowsState };
  try {
    fs.writeFileSync(SESSION_FILE, JSON.stringify(data, null, 2));
    console.log('[Main] Session saved.');
  } catch (err) {
    console.error('[Main] Failed to save session:', err);
  }
}

// Debounce saveSession
let saveTimeout: NodeJS.Timeout | null = null;
function debouncedSaveSession() {
  if (saveTimeout) clearTimeout(saveTimeout);
  saveTimeout = setTimeout(saveSession, 1000);
}

const isDev = process.env.NODE_ENV !== 'production';

function registerShortcuts() {
  globalShortcut.unregisterAll();
  
  globalShortcut.register('CommandOrControl+N', () => {
    createWindow();
  });

  globalShortcut.register('CommandOrControl+T', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) windowManagers.get(win.id)?.showOmnibar('new-tab');
  });
  
  globalShortcut.register('CommandOrControl+L', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) windowManagers.get(win.id)?.showOmnibar('current-tab');
  });
  
  globalShortcut.register('CommandOrControl+P', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) windowManagers.get(win.id)?.showTabSwitcher();
  });
  
  globalShortcut.register('Control+Tab', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) windowManagers.get(win.id)?.handleTabNavigate('next');
  });

  globalShortcut.register('Control+Shift+Tab', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) windowManagers.get(win.id)?.handleTabNavigate('prev');
  });

  globalShortcut.register('CommandOrControl+Tab', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) windowManagers.get(win.id)?.handleTabNavigate('next');
  });

  globalShortcut.register('CommandOrControl+Shift+Tab', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) windowManagers.get(win.id)?.handleTabNavigate('prev');
  });
  
  globalShortcut.register('CommandOrControl+W', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) windowManagers.get(win.id)?.closeCurrentTab();
  });
}

function createWindow(initialState?: WindowState) {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;

  const mainWindow = new BrowserWindow({
    x: initialState?.bounds.x,
    y: initialState?.bounds.y,
    width: initialState?.bounds.width || Math.floor(width * 0.8),
    height: initialState?.bounds.height || Math.floor(height * 0.8),
    frame: false,
    transparent: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  const uiView = new WebContentsView({
    webPreferences: {
      transparent: true,
      preload: path.join(__dirname, '../preload/preload-ui.js'),
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  mainWindow.contentView.addChildView(uiView);
  
  const manager = new TabManager(mainWindow, uiView, debouncedSaveSession, initialState);
  windowManagers.set(mainWindow.id, manager);

  uiView.webContents.on('did-finish-load', () => {
    // Re-sync UI state once it's loaded
    manager.broadcastTabsUpdate();
    if (initialState?.activeTabId) {
      manager.switchToTab(initialState.activeTabId);
    }
  });

  if (isDev) {
    uiView.webContents.loadURL('http://localhost:5173');
  } else {
    uiView.webContents.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  mainWindow.on('close', () => {
    windowManagers.delete(mainWindow.id);
    debouncedSaveSession();
  });

  mainWindow.on('closed', () => {
    if (windowManagers.size === 0 && !isQuitting) {
      if (process.platform !== 'darwin') {
        app.quit();
      }
    }
  });

  return mainWindow;
}

// Global IPC Handlers
ipcMain.on('open-url', (event, url) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) windowManagers.get(win.id)?.openTab(url);
});

ipcMain.on('switch-tab', (event, tabId) => {
  const win = BrowserWindow.fromWebContents(event.sender ?? (event as any).sender);
  if (win) windowManagers.get(win.id)?.switchToTab(tabId);
});

ipcMain.on('close-current-tab', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) windowManagers.get(win.id)?.closeCurrentTab();
});

ipcMain.on('hide-ui', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) windowManagers.get(win.id)?.hideUi();
});

ipcMain.on('navigate-active-tab', (event, url) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) windowManagers.get(win.id)?.navigateActiveTab(url);
});

function loadSession() {
  try {
    if (fs.existsSync(SESSION_FILE)) {
      const data: SessionData = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf-8'));
      if (data.windows && data.windows.length > 0) {
        data.windows.forEach(w => createWindow(w));
        return true;
      }
    }
  } catch (err) {
    console.error('[Main] Failed to load session:', err);
  }
  return false;
}

app.whenReady().then(() => {
  registerShortcuts();
  if (!loadSession()) {
    createWindow();
  }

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

app.on('before-quit', () => {
  isQuitting = true;
  saveSession();
});
