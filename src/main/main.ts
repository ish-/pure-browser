import { app, BrowserWindow, WebContentsView, screen, ipcMain, Menu, MenuItemConstructorOptions, session } from 'electron';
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
const SESSION_COOKIES_FILE = path.join(app.getPath('userData'), 'session-cookies.json');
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

/**
 * Save session cookies (cookies without an expiration date) to disk.
 * These would otherwise be lost between app restarts.
 */
async function saveSessionCookies() {
  try {
    const cookies = await session.defaultSession.cookies.get({});
    const sessionCookies = cookies.filter(c => !c.expirationDate);
    fs.writeFileSync(SESSION_COOKIES_FILE, JSON.stringify(sessionCookies, null, 2));
    console.log(`[Main] Saved ${sessionCookies.length} session cookies.`);
  } catch (err) {
    console.error('[Main] Failed to save session cookies:', err);
  }
}

/**
 * Restore previously saved session cookies, converting them to persistent
 * cookies with a 1-year expiry so they survive future restarts.
 */
async function restoreSessionCookies() {
  try {
    if (!fs.existsSync(SESSION_COOKIES_FILE)) return;
    const raw = fs.readFileSync(SESSION_COOKIES_FILE, 'utf-8');
    const cookies: Electron.Cookie[] = JSON.parse(raw);
    let restored = 0;
    for (const cookie of cookies) {
      try {
        const domain = cookie.domain?.startsWith('.') ? cookie.domain.slice(1) : cookie.domain;
        const url = `http${cookie.secure ? 's' : ''}://${domain}${cookie.path || '/'}`;
        await session.defaultSession.cookies.set({
          url,
          name: cookie.name,
          value: cookie.value,
          domain: cookie.domain,
          path: cookie.path,
          secure: cookie.secure,
          httpOnly: cookie.httpOnly,
          sameSite: cookie.sameSite as 'unspecified' | 'no_restriction' | 'lax' | 'strict' | undefined,
          expirationDate: Math.floor(Date.now() / 1000) + 365 * 24 * 60 * 60,
        });
        restored++;
      } catch (_) {
        // Skip individual cookie errors (e.g. invalid domain)
      }
    }
    console.log(`[Main] Restored ${restored}/${cookies.length} session cookies.`);
  } catch (err) {
    console.error('[Main] Failed to restore session cookies:', err);
  }
}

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
            label: 'Back',
            accelerator: 'CmdOrCtrl+[',
            click: () => {
                const win = BrowserWindow.getFocusedWindow();
                if (win) windowManagers.get(win.id)?.goBack();
            }
        },
        {
            label: 'Forward',
            accelerator: 'CmdOrCtrl+]',
            click: () => {
                const win = BrowserWindow.getFocusedWindow();
                if (win) windowManagers.get(win.id)?.goForward();
            }
        },
        { type: 'separator' },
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

// Horizontal swipe gesture back/forward – sender is the tab's WebContents
// Uses managed per-tab navigation history so back/forward survives session restore.
ipcMain.on('nav-gesture-back', (event) => {
  const wc = event.sender;
  console.log(`[nav-gesture] BACK received – wcId=${wc.id}, url=${wc.getURL()}`);
  for (const manager of windowManagers.values()) {
    if (manager.hasTabWebContents(wc.id)) {
      manager.goBackByWebContentsId(wc.id);
      break;
    }
  }
});

ipcMain.on('nav-gesture-forward', (event) => {
  const wc = event.sender;
  console.log(`[nav-gesture] FORWARD received – wcId=${wc.id}, url=${wc.getURL()}`);
  for (const manager of windowManagers.values()) {
    if (manager.hasTabWebContents(wc.id)) {
      manager.goForwardByWebContentsId(wc.id);
      break;
    }
  }
});

// Route gesture progress/cancel from a tab WebContents to its window's UI view
ipcMain.on('nav-gesture-progress', (event, data) => {
  for (const manager of windowManagers.values()) {
    if (manager.hasTabWebContents(event.sender.id)) {
      manager.sendToUi('nav-gesture-progress', data);
      break;
    }
  }
});

ipcMain.on('nav-gesture-cancel', (event) => {
  console.log(`[nav-gesture] CANCEL received – wcId=${event.sender.id}`);
  for (const manager of windowManagers.values()) {
    if (manager.hasTabWebContents(event.sender.id)) {
      manager.sendToUi('nav-gesture-cancel');
      break;
    }
  }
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

app.whenReady().then(async () => {
  setupMenu();

  // Set Content-Security-Policy headers for the UI renderer.
  // Production: strict policy (no eval). Dev: permissive for Vite HMR.
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          isDev
            ? "default-src 'self' 'unsafe-inline' 'unsafe-eval'; connect-src 'self' ws://localhost:* http://localhost:*"
            : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'"
        ]
      }
    });
  });

  // Restore session cookies saved from the previous run
  await restoreSessionCookies();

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

app.on('before-quit', async () => {
  // Clear any pending debounced save
  if (saveTimeout) clearTimeout(saveTimeout);

  // Save session state while windows are still valid (before isQuitting flag blocks it)
  saveSession();
  isQuitting = true;

  // Persist session cookies so users stay logged in
  await saveSessionCookies();

  // Flush all browsing data to disk
  try {
    await session.defaultSession.cookies.flushStore();
    console.log('[Main] Cookies flushed to disk.');
  } catch (err) {
    console.error('[Main] Failed to flush cookies:', err);
  }

  historyManager.flush();
});
