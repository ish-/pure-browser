import { app, BrowserWindow, WebContentsView, screen, ipcMain, Menu, MenuItemConstructorOptions } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { TabManager, TabManagerState } from './TabManager';
import { registerContextMenu } from './contextMenu';
import { HistoryManager } from './HistoryManager';

interface WindowState extends TabManagerState {
  bounds: Electron.Rectangle;
}

interface SessionData {
  windows: WindowState[];
}

const SESSION_FILE = path.join(app.getPath('userData'), 'session.json');
const windowManagers = new Map<number, TabManager>();
let isQuitting = false;
const historyManager = new HistoryManager();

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

function setupMenu() {
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin'
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' }
            ]
          } as MenuItemConstructorOptions
        ]
      : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'New Window',
          accelerator: 'CmdOrCtrl+N',
          click: () => createWindow()
        },
        {
          label: 'New Tab',
          accelerator: 'CmdOrCtrl+T',
          click: () => {
            const win = BrowserWindow.getFocusedWindow();
            if (win) windowManagers.get(win.id)?.showOmnibar('new-tab');
          }
        },
        {
          label: 'Close Tab',
          accelerator: 'CmdOrCtrl+W',
          click: () => {
            const win = BrowserWindow.getFocusedWindow();
            if (win) windowManagers.get(win.id)?.closeCurrentTab();
          }
        },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(process.platform === 'darwin'
          ? [
              { role: 'pasteAndMatchStyle' },
              { role: 'delete' },
              { role: 'selectAll' },
              { type: 'separator' },
              {
                label: 'Speech',
                submenu: [
                  { role: 'startSpeaking' },
                  { role: 'stopSpeaking' }
                ]
              }
            ]
          : [
              { role: 'delete' },
              { type: 'separator' },
              { role: 'selectAll' }
            ])
      ]
    },
    {
      label: 'View',
      submenu: [
          {
            label: 'Open URL / Search',
            accelerator: 'CmdOrCtrl+L',
            click: () => {
                const win = BrowserWindow.getFocusedWindow();
                if (win) windowManagers.get(win.id)?.showOmnibar('current-tab');
            }
          },
          {
            label: 'Switch Tab',
            accelerator: 'CmdOrCtrl+P',
            click: () => {
                const win = BrowserWindow.getFocusedWindow();
                if (win) windowManagers.get(win.id)?.showTabSwitcher();
            }
          },
          {
            label: 'Search Tabs',
            accelerator: 'CmdOrCtrl+E',
            click: () => {
                const win = BrowserWindow.getFocusedWindow();
                if (win) windowManagers.get(win.id)?.showTabSwitcher('search');
            }
          },
          {
            label: 'History',
            accelerator: 'CmdOrCtrl+Y',
            click: () => {
                const win = BrowserWindow.getFocusedWindow();
                if (win) windowManagers.get(win.id)?.showHistory();
            }
          },
          { type: 'separator' },
          {
            label: 'Reload',
            accelerator: 'CmdOrCtrl+R',
            click: () => {
              const win = BrowserWindow.getFocusedWindow();
              if (win) windowManagers.get(win.id)?.reloadActiveTab();
            }
          },
          {
            label: 'Force Reload',
            accelerator: 'CmdOrCtrl+Shift+R',
            click: () => {
              const win = BrowserWindow.getFocusedWindow();
              if (win) windowManagers.get(win.id)?.reloadActiveTab(true);
            }
          },
          { role: 'toggleDevTools' },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Navigation',
      submenu: [
        {
            label: 'Next Tab',
            accelerator: 'Ctrl+Tab',
            click: () => {
                const win = BrowserWindow.getFocusedWindow();
                if (win) windowManagers.get(win.id)?.handleTabNavigate('next');
            }
        },
        {
            label: 'Previous Tab',
            accelerator: 'Ctrl+Shift+Tab',
            click: () => {
                const win = BrowserWindow.getFocusedWindow();
                if (win) windowManagers.get(win.id)?.handleTabNavigate('prev');
            }
        }
      ]
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(process.platform === 'darwin'
          ? [
              { type: 'separator' },
              { role: 'front' },
              { type: 'separator' },
              { role: 'window' }
            ]
          : [
              { role: 'close' }
            ])
      ]
    },
    {
      role: 'help',
      submenu: [
        {
          label: 'Source Code',
          click: async () => {
            const { shell } = require('electron');
            await shell.openExternal('https://github.com/vlavad/pure-browser');
          }
        }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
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
  
  registerContextMenu(uiView.webContents);
  
  uiView.webContents.on('console-message', (event, level, message, line, sourceId) => {
    console.log(`[UI Renderer] ${message} (line ${line})`);
  });

  const manager = new TabManager(mainWindow, uiView, debouncedSaveSession, historyManager, initialState);
  windowManagers.set(mainWindow.id, manager);

  uiView.webContents.on('did-finish-load', () => {
    manager.broadcastTabsUpdate();
    if (initialState?.activeTabId) {
      manager.switchToTab(initialState.activeTabId);
    } else if (manager.getTabsCount() === 0) {
      manager.showHome();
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

// History IPC Handlers
ipcMain.handle('history:get-all', (_event, startTime?: number, endTime?: number) => {
  return historyManager.getAll(startTime, endTime);
});

ipcMain.handle('history:search', (_event, query: string, limit?: number) => {
  return historyManager.search(query, limit);
});

ipcMain.on('history:delete', (_event, ids: string[]) => {
  historyManager.deleteByIds(ids);
});

ipcMain.on('history:clear', () => {
  historyManager.clearAll();
});

ipcMain.on('show-history', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) windowManagers.get(win.id)?.showHistory();
});

function loadSession() {
  try {
    if (fs.existsSync(SESSION_FILE)) {
      const data: SessionData = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf-8'));
      if (data.windows && data.windows.length > 0) {
        // Filter out empty windows
        const validWindows = data.windows.filter(w => w.tabs && w.tabs.length > 0);
        if (validWindows.length > 0) {
          validWindows.forEach(w => createWindow(w));
          return true;
        }
      }
    }
  } catch (err) {
    console.error('[Main] Failed to load session:', err);
  }
  return false;
}

app.whenReady().then(() => {
  setupMenu();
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
  historyManager.flush();
});
