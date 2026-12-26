import { app, BrowserWindow, WebContents, WebContentsView, screen, ipcMain, Menu, MenuItemConstructorOptions, session, dialog, shell, systemPreferences } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { TabManager, TabManagerState, BROWSER_SCHEME, tabOwner } from './TabManager';
import { newTabId, uniqueTabIds } from './tabIds';
import { cleanSpaceColor } from '../shared/spaceColors';
import { addSpace, allSpaces, cleanSpaceIcon, cleanSpaceName, moveSpace, newSpaceId, otherSpacesTabs, readSession, removeSpace, spaceById, spaceByNumber, spaceRows, spaceState, SessionData, SpaceInfo, SpaceState, WindowState } from './spaces';
import { registerContextMenu, popupListMenu, setupContextMenu } from './contextMenu';
import { HistoryManager } from './HistoryManager';
import { setupExtensions, listExtensions, removeExtension, openPopupWindow, extensionsLibrary } from './extensions';
import { setupExtensionCommands, extensionCommandsMenu, extensionKeys } from './extensionCommands';
import { setupExtensionInstallEvents } from './extensionInstallEvents';
import { setupExtensionIconPaths } from './extensionIcons';
import {
  setupExtensionMenu, showExtensionMenu, ensureClickAccess, sendActionClick, clickExtensionAction, setSiteAccessModeFromPage,
  addSiteFromPage, removeSiteFromPage,
} from './extensionMenu';
import { watchExtensionVisibility, hiddenExtensions, setExtensionHidden } from './extensionVisibility';
import {
  watchInstalledExtensions, listInstalledExtensions, setExtensionEnabled, uninstallInstalledExtension,
  extensionOptionsUrl, showExtensionInFolder, isExtensionId, notifyExtensionsChanged,
} from './installedExtensions';
import {
  setupExtensionUpdates, extensionUpdatesState, checkExtensionUpdates, installExtensionUpdate, setExtensionAutoUpdate,
  extensionUpdateSettingsChanged, assertMayEnable, extensionSwitchedByUser, extensionNotice,
} from './extensionUpdates';
import { EMPTY_FIND_RESULT, FindOptions } from './findInPage';
import { EMPTY_OUTLINE } from './pageOutline';
import { setupCommands, runCommand, runTabAction, copyLink, commandMenuItem, commandStates } from './commands';
import { COMMANDS, CommandId, commandAccelerator, commandSpec, isCommandId } from '../shared/commands';
import { loadKeyBindings, keyBindings, setKeyBinding, resetKeyBinding, recordKeys, cancelRecording } from './keyBindings';
import { setWindowControls, titleBarModeOf, setTitleBarColor, setTitleBarHiddenButtons, titleBarInset, titleBarContents, TitleBarAction, TitleBarMode, TITLE_BAR_ACTIONS, setExtensionNotice, setExtensionKeys, setHiddenExtensions, refreshTitleBars, setPageColorTone, setDownloadsIndicator, showDownloadStarted } from './windowControls';
import { setPageBorder, setPageBorderColorMode } from './pageBorder';
import { setupSitePermissions, listSitePermissions, setSitePermission, clearSitePermissions, sitePermissionRows, resetSitePermissions, Decision } from './sitePermissions';
import { clearSiteData, siteDataInfo, SiteDataKind, SiteDetails } from './siteData';
import { originLabel, settingsOrigin } from '../shared/siteSettings';
import { setupTabLifecycle, tabLifecycleSettingsChanged } from './tabLifecycle';
import { setTitleBarRevealPx } from './titleBarAutoHide';
import { setupDisplayCapture } from './displayCapture';
import { listArchivedTabs, takeArchivedTab, removeArchivedTab, clearArchivedTabs } from './tabArchive';
import { setupDownloads, listDownloads, downloadAction, clearDownloads, isDownloadAction } from './downloads';
import { droppedItems, fileUrlItems, localFolderName, showLocalFile, type FilesAndLinks } from './localFiles';
import { defaultBrowserStatus, makeDefaultBrowser, openFromOtherApps, receiveFromOtherApps, waitingFromOtherApps } from './defaultBrowser';
import { sampleTasks, endTaskProcess } from './tasks';
import { setupAgentAccess } from './agentAccess';
import { startAgentServer } from './mcpServer';
import { setupTdTextures } from './tdTextures';
import { useChromeUserAgent } from './userAgent';
import { setupDrmNotice } from './drmNotice';
import { setupPasskeyRequests } from './passkeyRequests';
import { setupLoadErrors } from './loadErrors';
import { writeFileAtomic } from './writeFileAtomic';
import { loadClosedTabs, onReopenWindow, onReopenSpace, pushClosed, flushClosedTabs, clearClosedTabs } from './closedTabs';
import { migrateSearchSettings, normalizeSearchSettings, searchEnginesInfo } from './searchEngines';
import { setupSearchSuggest } from './searchSuggest';
import { SEARCH_DEFAULTS, defaultEngine } from '../shared/searchEngines';
import { isOutsideAddress } from '../shared/address';

/** A closed window as ⌘⇧T keeps it: its space, and where the window was. Before spaces it had no SpaceInfo. */
type ClosedWindowState = TabManagerState & Partial<SpaceInfo> & Omit<WindowState, 'spaceId'>;

// One process per profile. Without the lock a second launch restores the same session.json
// into windows of its own process, which Cmd+` and App Exposé do not cycle with ours (both
// work per process), and on quit it writes its windows over ours. app.exit stops it right
// here, before ready and without before-quit; the running process opens a window instead
// ('second-instance' below). The lock is keyed on userData: --user-data-dir runs alongside.
if (!app.requestSingleInstanceLock()) {
  console.log('[Main] Already running with this profile: the running instance opens a new window.');
  app.exit(0);
}

// Links and files from other apps come before ready when one launches us (openFromOtherApp below).
receiveFromOtherApps();

useChromeUserAgent();
setupDrmNotice();
setupLoadErrors();
// The spaces are read only when a page asks.
setupPasskeyRequests((wc) => allSpaces().some((m) => m.isActiveTabWebContents(wc)));

const SESSION_FILE = path.join(app.getPath('userData'), 'session.json');
const SESSION_COOKIES_FILE = path.join(app.getPath('userData'), 'session-cookies.json');
const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json');
// Our icon instead of Electron's (source: resources/icon.svg). `electron .` runs inside
// node_modules' Electron.app, so macOS shows that bundle's icon until whenReady sets the Dock
// icon, and Finder, the Dock tooltip and the menu bar's app name still come from the bundle.
const APP_ICON = path.join(app.getAppPath(), 'resources', 'icon.png');
/** The space each browser window shows, by window id (showSpace). Every space, shown or not: allSpaces (spaces.ts). */
const windowManagers = new Map<number, TabManager>();
/** Each browser window's overlay: the window keeps it whatever space it shows. */
const windowOverlays = new Map<number, WebContentsView>();
/** Browser windows by when they were last in front, the latest first (Move Tab to Other Window). */
let windowFocusOrder: number[] = [];
let isQuitting = false;
const historyManager = new HistoryManager();
// The end-to-end tests (tests/e2e) reach the windows' tabs through the main process's inspector.
if (process.env.SYGN_E2E === '1') {
  Object.assign(globalThis, { __sygnE2E: { windowManagers, spaces: allSpaces, historyManager, settings: () => browserSettings, runCommand } });
}

/* ────── Settings persistence ────── */
const DEFAULT_SETTINGS: Record<string, any> = {
  ...SEARCH_DEFAULTS, // searchEngines, defaultSearchEngine, searchKeywordTrigger, searchExtensionKeywords (src/shared/searchEngines.ts)
  startupBehavior: 'restore',
  theme: 'system',
  pageZoom: 100,
  // Not on the Settings page: the title bar last chosen with ⌘⇧D, for a new window with no browser window in front (newWindowTitleBar).
  showWindowControls: true,
  titleBarRevealPx: 32, // 4 – 100: how near the top the pointer brings the hidden title bar, in the middle third of the width (titleBarAutoHide.ts)
  titleBarColor: 'system', // 'system' | 'page' | 'custom'
  titleBarCustomColor: '#2e3440',
  titleBarHiddenButtons: [], // ids from src/shared/titleBarButtons.ts that the title bar leaves out
  pageBorderWidth: 6,  // 0 – 32 px around the page, 0: none (pageBorder.ts)
  pageBorderRadius: 8, // 0 – 32 px, the page's corners inside the border
  pageBorderColor: 'titleBar', // 'titleBar' | 'system' | 'page' | 'custom'
  pageBorderCustomColor: '#2e3440',
  pageColorTone: 0,              // 0 – 30 %: the title bar and border that match the page, that much lighter or darker (colorTone.ts)
  pageColorToneDirection: 'auto', // 'auto' (darker on light pages, lighter on dark ones) | 'darker' | 'lighter'
  pageLoadEffect: 'blur', // 'blur' | 'fade' | 'off': the page in front while the next one loads (pageLoadDim.ts)
  pageLoadBlurPx: 8,      // 1 – 40, for 'blur'
  pageLoadTintColor: '#000000', // laid over the blurred page
  pageLoadTintOpacity: 0,  // 0 – 100 %, 0: no tint
  pageLoadDimMs: 150,     // 0 – 1000, how long the page takes to blur or fade
  overlayBackdropType: 'shade',    // 'shade' | 'blur' | 'both' | 'off': behind the overlay's dialogs (omnibar, Cmd+E, history…), not the find bar
  overlayBackdropColor: '#000000', // the shade's colour
  overlayBackdropBlurPx: 8,        // 1 – 40, the page's blur
  overlayBackdropOpacity: 30,      // 0 – 100 %
  overlayBackdropMs: 150,          // 0 – 1000, fade-in when a dialog opens
  doNotTrack: false,
  blockThirdPartyCookies: false,
  clearDataOnExit: false,
  downloadPath: '',
  askBeforeDownload: false, // true: the save dialog before every download
  switchToNewTab: true,
  closeWindowWithLastTab: false,
  enableJavascript: true,
  enableImages: true,
  enableWebGL: true,
  hiddenRecommendations: [], // extension IDs whose card the user hid on browser://home (Recommendations.tsx)
  extensionsMinimumReleaseAge: 10, // days an update stays the newest before Auto-update installs it (extensionUpdates.ts)
  // Tabs not on screen (tabLifecycle.ts); the same defaults in Settings.tsx, whose Performance section resets them
  tabSleepAfterMinutes: 60,              // the page is closed, 0: never
  tabSleepOnMemoryPressure: true,        // sooner while the system is short of memory
  tabSleepWarnAfterMinutes: 15,          // …after this while macOS reports 'warn'
  tabFreeze: 'off',                      // 'off' | 'battery' | 'always': the page stops running
  tabFreezeAfterMinutes: 10,
  tabArchiveAfterHours: 0,               // closed into the archive (tabArchive.ts), 0: never
  tabKeepAwakeAudioMinutes: 5,           // after the page last played sound
  tabKeepAwakeBackgroundActivity: true,  // a title or icon that changes while hidden (unread counts)
  tabKeepAwakeUnsavedInput: true,        // text typed and not sent
  tabExemptSites: [],                    // hosts left alone, subdomains included
};

function loadSettings(): Record<string, any> {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const raw = fs.readFileSync(SETTINGS_FILE, 'utf-8');
      const saved = JSON.parse(raw);
      migrateSearchSettings(saved);
      const settings = { ...DEFAULT_SETTINGS, ...saved };
      normalizeSearchSettings(settings);
      return settings;
    }
  } catch (err) {
    console.error('[Main] Failed to load settings:', err);
  }
  return { ...DEFAULT_SETTINGS };
}

function saveSettings(settings: Record<string, any>) {
  try {
    writeFileAtomic(SETTINGS_FILE, JSON.stringify(settings, null, 2));
    console.log('[Main] Settings saved.');
  } catch (err) {
    console.error('[Main] Failed to save settings:', err);
  }
}

let browserSettings = loadSettings();
setTitleBarColor(browserSettings.titleBarColor, browserSettings.titleBarCustomColor);
setTitleBarRevealPx(browserSettings.titleBarRevealPx);
setTitleBarHiddenButtons(browserSettings.titleBarHiddenButtons);
setPageBorder(browserSettings.pageBorderWidth, browserSettings.pageBorderRadius);
setPageBorderColorMode(browserSettings.pageBorderColor, browserSettings.pageBorderCustomColor);
setPageColorTone(browserSettings.pageColorTone, browserSettings.pageColorToneDirection);

/* ────── Web-request handlers (DNT, third-party cookie blocking, image blocking) ────── */
// Any session.webRequest listener makes Electron route requests through its own
// proxy instead of the extensions one, which silently disables chrome.webRequest
// and declarativeNetRequest for every extension (electron/electron#55700).
// So each listener is registered only while the setting that needs it is on.
const WEB_REQUEST_SETTINGS = ['doNotTrack', 'blockThirdPartyCookies', 'enableImages'];

function addPrivacyHeaders(
  details: Electron.OnBeforeSendHeadersListenerDetails,
  callback: (response: Electron.BeforeSendResponse) => void
) {
  callback({ requestHeaders: { ...details.requestHeaders, DNT: '1', 'Sec-GPC': '1' } });
}

function stripThirdPartyCookies(
  details: Electron.OnHeadersReceivedListenerDetails,
  callback: (response: Electron.HeadersReceivedResponse) => void
) {
  const responseHeaders = { ...details.responseHeaders };
  if (details.referrer) {
    try {
      const reqHost = new URL(details.url).hostname;
      const refHost = new URL(details.referrer).hostname;
      // Consider same root domain as first-party
      if (reqHost !== refHost && !reqHost.endsWith(`.${refHost}`) && !refHost.endsWith(`.${reqHost}`)) {
        delete responseHeaders['set-cookie'];
        delete responseHeaders['Set-Cookie'];
      }
    } catch { /* ignore malformed URLs */ }
  }
  callback({ responseHeaders });
}

function blockImages(
  details: Electron.OnBeforeRequestListenerDetails,
  callback: (response: Electron.CallbackResponse) => void
) {
  callback({ cancel: details.resourceType === 'image' });
}

/** (Re)register webRequest listeners to match the current settings. Affects pages loaded afterwards. */
function syncWebRequestHandlers() {
  const { webRequest } = session.defaultSession;
  webRequest.onBeforeSendHeaders(browserSettings.doNotTrack ? addPrivacyHeaders : null);
  webRequest.onHeadersReceived(browserSettings.blockThirdPartyCookies ? stripThirdPartyCookies : null);
  webRequest.onBeforeRequest(browserSettings.enableImages === false ? blockImages : null);
}

/** A window as the session saves it. */
function windowState(window: BrowserWindow, space: TabManager): WindowState {
  return {
    bounds: window.getBounds(),
    titleBar: titleBarModeOf(window) === 'auto' ? 'auto' : 'pinned',
    spaceId: space.space.id,
  };
}

/** An unnamed space with no page but browser:// ones: nothing to keep once no window shows it. */
function isDisposable(space: TabManager): boolean {
  return !space.space.name && space.tabUrls().every(url => url.startsWith(`${BROWSER_SCHEME}://`));
}

function saveSession() {
  if (isQuitting) return;
  
  const windows: WindowState[] = [];
  for (const [windowId, manager] of windowManagers.entries()) {
    const window = BrowserWindow.fromId(windowId);
    if (window && !window.isDestroyed()) windows.push(windowState(window, manager));
  }
  const spaces = allSpaces().filter(s => s.isAttached() || !isDisposable(s)).map(spaceState);

  const data: SessionData = { spaces, windows };
  try {
    writeFileAtomic(SESSION_FILE, JSON.stringify(data, null, 2));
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

// Suppress Electron's security warnings. They are designed for apps that load
// a single known page, not for a web browser that intentionally loads arbitrary
// websites in tab webContents. The UI renderer has a proper CSP via <meta> tag.
process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

/**
 * Save session cookies (cookies without an expiration date) to disk.
 * These would otherwise be lost between app restarts.
 */
async function saveSessionCookies() {
  try {
    const cookies = await session.defaultSession.cookies.get({});
    const sessionCookies = cookies.filter(c => !c.expirationDate);
    writeFileAtomic(SESSION_COOKIES_FILE, JSON.stringify(sessionCookies, null, 2));
    console.log(`[Main] Saved ${sessionCookies.length} session cookies.`);
  } catch (err) {
    console.error('[Main] Failed to save session cookies:', err);
  }
}

/**
 * Delete the saved session cookies. They are mostly sign-ins, kept in plain JSON, and the next
 * start would restore them: clearing browsing data must not leave them behind.
 */
function forgetSessionCookies() {
  try {
    fs.rmSync(SESSION_COOKIES_FILE, { force: true });
  } catch (err) {
    console.error('[Main] Failed to delete saved session cookies:', err);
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
    // Domain cookies that might be such a copy (see below), keyed `.host|name|path`.
    const domainCookies = new Set(
      (await session.defaultSession.cookies.get({}))
        .filter(c => !c.hostOnly)
        .map(c => `${c.domain}|${c.name}|${c.path}`)
    );
    let restored = 0;
    let dropped = 0;
    for (const cookie of cookies) {
      try {
        const domain = cookie.domain?.startsWith('.') ? cookie.domain.slice(1) : cookie.domain;
        const url = `http${cookie.secure ? 's' : ''}://${domain}${cookie.path || '/'}`;
        // Restores before the fix below left a domain copy of a host-only cookie for `.host`,
        // persistent for a year, which still goes first in every request: github.com read its
        // stale `_gh_sess`, took the password, then answered /sessions/verified-device with 404.
        // An expired cookie with the copy's domain, name and path removes the copy alone (the
        // host-only one stayed, tested).
        if (cookie.hostOnly && domainCookies.has(`.${domain}|${cookie.name}|${cookie.path}`)) {
          await session.defaultSession.cookies.set({
            url,
            name: cookie.name,
            value: '',
            domain,
            path: cookie.path,
            secure: cookie.secure,
            httpOnly: cookie.httpOnly,
            expirationDate: 1,
          });
          dropped++;
        }
        await session.defaultSession.cookies.set({
          url,
          name: cookie.name,
          value: cookie.value,
          // Electron puts a dot before any domain given, so a host-only cookie came back as one
          // for `.www.site.com`. The site's own cookie of that name then lived beside it and
          // could neither replace nor delete it, and the stale one went first in every request:
          // signing in on xvideos.com reloaded the page still signed out. The url alone keeps
          // the cookie host-only.
          ...(cookie.hostOnly ? {} : { domain: cookie.domain }),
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
    console.log(`[Main] Restored ${restored}/${cookies.length} session cookies` +
      (dropped ? `, dropped ${dropped} stale domain copies.` : '.'));
  } catch (err) {
    console.error('[Main] Failed to restore session cookies:', err);
  }
}

// Our own items come from the command registry (src/shared/commands.ts), which also
// feeds the command palette and the cheat sheet on browser://home: change titles and
// hotkeys there. Role items keep Electron's default accelerators.
function setupMenu() {
  const cmd = commandMenuItem;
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
            ] as MenuItemConstructorOptions[]
          } as MenuItemConstructorOptions
        ]
      : []),
    {
      label: 'File',
      submenu: [
        cmd('window.new'),
        cmd('tab.new'),
        cmd('tab.openFile'),
        cmd('tab.close'),
        cmd('tab.reopenClosed'),
        { type: 'separator' },
        cmd('tab.togglePin'),
        cmd('tab.toggleKeepAwake'),
        { type: 'separator' },
        cmd('agent.shareTab'),
        cmd('agent.stopAll'),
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
                ] as MenuItemConstructorOptions[]
              }
            ] as MenuItemConstructorOptions[]
          : [
              { role: 'delete' },
              { type: 'separator' },
              { role: 'selectAll' }
            ] as MenuItemConstructorOptions[]),
        { type: 'separator' },
        // Toggles (Cmd/Ctrl+Alt+R regex, Cmd/Ctrl+Alt+C case) and Cmd/Ctrl+Enter (click)
        // are handled by the find bar itself, see FindBar.tsx.
        cmd('page.find'),
        cmd('page.goToHeading'),
      ]
    },
    {
      label: 'View',
      submenu: [
          cmd('view.commandPalette'),
          cmd('page.openUrl'),
          cmd('tab.switch'),
          cmd('tab.search'),
          cmd('view.history'),
          cmd('view.downloads'),
          cmd('view.extensions'),
          cmd('view.taskManager'),
          cmd('view.settings'),
          { type: 'separator' },
          cmd('page.reload'),
          cmd('page.hardReload'),
          cmd('view.devTools'),
          cmd('view.console'),
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' },
          // A checkbox: Electron flips `checked` before the click, then toggleTitleBar sets it from the window.
          cmd('view.windowControls', {
            id: WINDOW_CONTROLS_MENU_ID,
            type: 'checkbox',
            checked: titleBarMenuChecked,
          })
      ]
    },
    {
      label: 'Navigation',
      submenu: [
        cmd('nav.back'),
        cmd('nav.forward'),
        cmd('nav.backAcrossTabs'),
        cmd('nav.forwardAcrossTabs'),
        { type: 'separator' },
        cmd('tab.next'),
        cmd('tab.previous'),
        {
          label: 'Go to Tab',
          submenu: [
            cmd('tab.select1'),
            cmd('tab.select2'),
            cmd('tab.select3'),
            cmd('tab.select4'),
            cmd('tab.select5'),
            cmd('tab.select6'),
            cmd('tab.select7'),
            cmd('tab.select8'),
            cmd('tab.select9'),
          ],
        },
      ]
    },
    {
      label: 'Spaces',
      submenu: [
        cmd('space.new'),
        { type: 'separator' },
        cmd('space.select1'),
        cmd('space.select2'),
        cmd('space.select3'),
        cmd('space.select4'),
        cmd('space.select5'),
        cmd('space.select6'),
        cmd('space.select7'),
        cmd('space.select8'),
        cmd('space.select9'),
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
            ] as MenuItemConstructorOptions[]
          : [
              // The role's default, Ctrl+W, is Close Tab's; Ctrl+Shift+W closes the window, as in Chrome.
              { role: 'close', accelerator: 'Ctrl+Shift+W' }
            ] as MenuItemConstructorOptions[])
      ]
    },
    {
      role: 'help',
      submenu: [
        {
          label: 'Source Code',
          click: async () => {
            const { shell } = require('electron');
            await shell.openExternal('https://github.com/ish-/sygn-browser');
          }
        }
      ]
    }
  ];

  // Only a menu item binds keys: palette-only commands the user gave keys to (keyBindings.ts) go here.
  const labels = new Set<string>();
  const collect = (items: MenuItemConstructorOptions[]) => items.forEach((item) => {
    if (item.label) labels.add(item.label);
    if (Array.isArray(item.submenu)) collect(item.submenu);
  });
  collect(template);
  const unlisted = (Object.keys(COMMANDS) as CommandId[]).filter(
    (id) => commandAccelerator(id, process.platform === 'darwin') && !labels.has(commandSpec(id).title),
  );
  const viewMenu = template.find((m) => m.label === 'View');
  if (unlisted.length > 0 && Array.isArray(viewMenu?.submenu)) {
    viewMenu.submenu.push({ type: 'separator' }, { label: 'More Commands', submenu: unlisted.map((id) => cmd(id)) });
  }

  // Extension shortcuts (chrome.commands) get the keys the menus above leave free; see extensionCommands.ts.
  const windowMenu = template.findIndex((m) => m.label === 'Window');
  template.splice(windowMenu < 0 ? template.length : windowMenu, 0, extensionCommandsMenu(template, [cmd('view.extensionsPage')]));

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
  syncTitleBarMenuItem(BrowserWindow.getFocusedWindow());
  // The keys the extensions got, for their icons' tooltips in the title bar.
  setExtensionKeys(extensionKeys());
}

/** A space no window shows yet, added to the list: new and unnamed, or from a saved state, keeping its id while no other space has it. */
function makeSpace(state?: TabManagerState & Partial<SpaceInfo>): TabManager {
  const info: SpaceInfo = { id: state?.id && !spaceById(state.id) ? state.id : newSpaceId() };
  if (state?.name) info.name = state.name;
  if (state?.icon) info.icon = state.icon;
  const color = cleanSpaceColor(state?.color);
  if (color) info.color = color;
  const space = new TabManager(info, debouncedSaveSession, historyManager, () => browserSettings, state);
  addSpace(space);
  return space;
}

/** A space dropped from the list: its pages close. */
function dropSpace(space: TabManager) {
  removeSpace(space);
  space.detach();
  space.discard();
  spacesChanged();
}

/**
 * The list of spaces or what a window shows changed: each window's switcher gets its row again
 * (SpaceBar.tsx, spaceRows), and the session is saved.
 */
function spacesChanged() {
  for (const [id, overlay] of windowOverlays) {
    const win = BrowserWindow.fromId(id);
    const wc = overlay.webContents;
    if (win && !win.isDestroyed() && !wc.isDestroyed()) wc.send('update-spaces', spaceRows(win));
  }
  debouncedSaveSession();
}

/**
 * Delete a space (the switcher's row): unless it holds only browser:// pages, it goes onto ⌘⇧T's
 * stack, which brings it back into the window ⌘⇧T is pressed in. A window showing it shows the
 * nearest space no window shows instead, after it in the row first, or a new one.
 */
function deleteSpace(space: TabManager, from: BrowserWindow | null) {
  const remember = !isDisposable(space);
  if (remember) pushClosed({ kind: 'space', space: spaceState(space) });
  const shownIn = space.window();
  if (shownIn) {
    const list = allSpaces();
    const i = list.indexOf(space);
    const free = (s: TabManager) => s !== space && !s.isAttached();
    showSpace(shownIn, list.slice(i + 1).find(free) ?? list.slice(0, i).reverse().find(free) ?? makeSpace());
  }
  if (allSpaces().includes(space)) dropSpace(space);
  const toastIn = from ?? shownIn;
  if (remember && toastIn) windowManagers.get(toastIn.id)?.showToast(`Deleted ${space.space.name ?? 'the space'}`, 'Reopen Closed Tab brings it back');
}

/**
 * Show `space` in the browser window `win`, in place of the space it shows (⌃1 – ⌃9, New Space).
 * A space another window shows stays there: that window comes to the front instead. The space
 * left goes if it was unnamed with nothing worth keeping (isDisposable).
 */
function showSpace(win: BrowserWindow, space: TabManager) {
  const shownIn = space.window();
  if (shownIn) {
    if (shownIn !== win) {
      windowManagers.get(win.id)?.hideUi();
      shownIn.focus();
    }
    return;
  }
  const overlay = windowOverlays.get(win.id);
  if (!overlay) return;
  const left = windowManagers.get(win.id);
  // An open tab switcher stays, with the new space's tabs (the row of spaces is in it).
  const keepSwitcher = left?.currentMode === 'tab-switcher';
  space.attachTo(win, overlay, keepSwitcher);
  windowManagers.set(win.id, space);
  space.showActiveTab(keepSwitcher);
  // A space with no tabs opened browser://home, which closed the switcher.
  if (space.currentMode === 'tab-switcher') space.showTabSwitcher('search');
  else space.focusFront();
  if (left && left !== space && isDisposable(left)) dropSpace(left);
  spacesChanged();
}

/** A new browser window showing `space`, by default a new unnamed one. */
function createWindow(opts: { space?: TabManager; bounds?: Partial<Electron.Rectangle>; titleBar?: unknown } = {}) {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;

  const mainWindow = new BrowserWindow({
    x: opts.bounds?.x,
    y: opts.bounds?.y,
    width: opts.bounds?.width || Math.floor(width * 0.8),
    height: opts.bounds?.height || Math.floor(height * 0.8),
    frame: false,
    transparent: true,
    backgroundColor: '#333333',
    icon: APP_ICON, // Windows and Linux; macOS takes the Dock icon (whenReady)
    webPreferences: {
      // The window's own webContents hosts the title bar strip (titleBarPage.ts), which uses
      // browserAPI.titleBar* and window.browserAction. One shared preload: sandboxed preloads
      // cannot require a chunk shared between two of them.
      preload: path.join(__dirname, '../preload/preload-ui.js'),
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
  // Before the TabManager, so that its first layout already leaves room for the strip.
  setWindowControls(mainWindow, newWindowTitleBar(opts.titleBar));

  registerContextMenu(uiView.webContents);
  
  uiView.webContents.on('console-message', ({ message, lineNumber }) => {
    console.log(`[UI Renderer] ${message} (line ${lineNumber})`);
  });

  const space = opts.space ?? makeSpace();
  space.attachTo(mainWindow, uiView);
  windowManagers.set(mainWindow.id, space);
  windowOverlays.set(mainWindow.id, uiView);
  spacesChanged();
  const windowId = mainWindow.id;
  const toFront = () => { windowFocusOrder = [windowId, ...windowFocusOrder.filter(id => id !== windowId)]; };
  toFront();
  mainWindow.on('focus', toFront);
  // A new window comes to the front: the View menu's checkbox shows its title bar.
  syncTitleBarMenuItem(mainWindow);

  // The active tab loads once the overlay has: its view goes under the overlay. Tabs kept awake
  // load then too, behind it.
  uiView.webContents.on('did-finish-load', () => {
    const shown = windowManagers.get(windowId);
    shown?.broadcastTabsUpdate();
    shown?.showActiveTab();
  });

  if (isDev) {
    uiView.webContents.loadURL('http://localhost:5173');
  } else {
    uiView.webContents.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  mainWindow.on('close', () => {
    const shown = windowManagers.get(windowId);
    windowManagers.delete(windowId);
    // Not while quitting: the session brings the windows back with their spaces.
    if (shown && !isQuitting) {
      if (shown.space.name) {
        // A named space stays in the list, its tabs asleep, for a window to show again.
        shown.detach();
        shown.sleepAll();
      } else {
        // An unnamed one goes with its window; ⌘⇧T can open both again, unless it held only
        // internal pages. Its pages close with the window (TabManager.wireWindow).
        const state: ClosedWindowState = { ...spaceState(shown), ...windowState(mainWindow, shown) };
        delete (state as Partial<WindowState>).spaceId;
        if (!isDisposable(shown)) pushClosed({ kind: 'window', window: state });
        removeSpace(shown);
      }
    }
    spacesChanged();
  });

  mainWindow.on('closed', () => {
    // The space shown closes its pages, the overlay among them; a named space let go of it first.
    const overlay = windowOverlays.get(windowId)?.webContents;
    if (overlay && !overlay.isDestroyed()) overlay.close();
    windowOverlays.delete(windowId);
    windowFocusOrder = windowFocusOrder.filter(id => id !== windowId);
    if (windowManagers.size === 0 && !isQuitting) {
      if (process.platform !== 'darwin') {
        app.quit();
      }
    }
  });

  return mainWindow;
}

/** Open a window with the given URLs as tabs (used by chrome.windows.create). */
function createWindowWithUrls(urls: string[], bounds: Partial<Electron.Rectangle> = {}) {
  if (urls.length === 0) return createWindow();
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const tabs = urls.map((url) => ({ id: newTabId(), url, title: url }));
  return createWindow({
    space: makeSpace({
      tabs,
      openOrder: tabs.map(t => t.id),
      switchHistory: tabs.map(t => t.id),
      activeTabId: tabs[0].id,
    }),
    bounds: {
      x: bounds.x ?? Math.floor(width * 0.1),
      y: bounds.y ?? Math.floor(height * 0.1),
      width: bounds.width ?? Math.floor(width * 0.8),
      height: bounds.height ?? Math.floor(height * 0.8),
    },
  });
}

// Global IPC Handlers

/**
 * A mailto:, tel: or sms: address typed in the omnibar goes to the system's app for it, as in
 * Chrome: the overlay closes, and no tab opens or changes (resolveTyped, isOutsideAddress).
 */
function openedOutside(url: unknown, manager: TabManager | undefined): boolean {
  if (typeof url !== 'string' || !isOutsideAddress(url)) return false;
  manager?.hideUi();
  shell.openExternal(url).catch((err) => manager?.showToast('No app opens this address', String(err?.message ?? err)));
  return true;
}

ipcMain.on('open-url', (event, url) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const manager = win ? windowManagers.get(win.id) : undefined;
  if (openedOutside(url, manager)) return;
  // A local file or folder (a path typed in the omnibar, see localFiles.ts) opens as dropped files do.
  if (typeof url === 'string' && url.startsWith('file:')) manager?.openFilesAndLinks(fileUrlItems(url));
  else manager?.openTab(url);
});

// ⌘Enter, ⌘-click or middle-click in the omnibar: a background tab. Local files and browser:// pages
// open as with Enter (localFiles.ts brings the first file to the front; an internal page is reused).
ipcMain.on('open-url-background', (event, url) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const manager = win ? windowManagers.get(win.id) : undefined;
  if (!manager || typeof url !== 'string' || !url || openedOutside(url, manager)) return;
  manager.hideUi();
  if (url.startsWith('file:')) manager.openFilesAndLinks(fileUrlItems(url));
  else if (url.startsWith('browser://')) manager.openTab(url);
  else manager.openUrlInBackground(url);
});

ipcMain.on('switch-tab', (event, tabId) => {
  const win = BrowserWindow.fromWebContents(event.sender ?? (event as any).sender);
  if (win) windowManagers.get(win.id)?.switchToTab(tabId);
});

ipcMain.on('close-current-tab', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) windowManagers.get(win.id)?.closeCurrentTab();
});

// From the tab switcher: closing the active tab there keeps the switcher open. A pinned tab
// stays, unloaded at its pinned page.
ipcMain.on('close-tab', (event, tabId) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) windowManagers.get(win.id)?.closeTabOrUnload(String(tabId), true);
});

ipcMain.on('toggle-tab-mute', (event, tabId) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) windowManagers.get(win.id)?.toggleTabMute(String(tabId));
});

// The tab switcher's pin and keep-awake buttons, and its drag and Alt+↑/↓ (TabManager.moveTab).
ipcMain.on('tab:set-pinned', (event, tabId: unknown, pinned: unknown) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) windowManagers.get(win.id)?.setPinned(String(tabId), pinned === true);
});

ipcMain.on('tab:set-keep-awake', (event, tabId: unknown, on: unknown) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) windowManagers.get(win.id)?.setKeepAwake(String(tabId), on === true);
});

ipcMain.on('tab:move', (event, tabId: unknown, beforeId: unknown, pinned: unknown) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) windowManagers.get(win.id)?.moveTab(String(tabId), typeof beforeId === 'string' ? beforeId : null, pinned === true);
});

// A tab's right-click menu in the switcher: a command that acts on the tab in front, for the row's tab (commands.ts)
ipcMain.on('tab:action', (event, tabId: unknown, action: unknown) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) runTabAction(action, win, String(tabId));
});

// Its Copy URL and Copy as Markdown Link, for any row: a tab of this space or another, or an archived one
ipcMain.on('ui:copy-link', (event, url: unknown, title: unknown, markdown: unknown) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const manager = win ? windowManagers.get(win.id) : undefined;
  if (manager && typeof url === 'string' && url) copyLink(manager, url, typeof title === 'string' ? title : '', markdown === true);
});

// Buttons of the title bar strip: the window's own webContents, or the auto-hiding strip's view.
ipcMain.on('titlebar:action', (event, action: TitleBarAction) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || event.sender !== titleBarContents(win) || !TITLE_BAR_ACTIONS.includes(action)) return;
  // The pin at the right: ⌘⇧D, for this window.
  if (action === 'pin-title-bar') runCommand('view.windowControls', win);
  else windowManagers.get(win.id)?.titleBarAction(action);
});

// A right click on the page's title and URL in the title bar strip: Site Settings, then copying the URL.
ipcMain.on('titlebar:page-menu', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const manager = win ? windowManagers.get(win.id) : undefined;
  if (!win || !manager || event.sender !== titleBarContents(win)) return;
  const url = manager.activeTabInfo()?.url ?? '';
  // The keys are shown only: the application menu binds them. Run in this window, which may not be the focused one.
  const item = (id: CommandId, enabled: boolean): MenuItemConstructorOptions =>
    commandMenuItem(id, { enabled, registerAccelerator: false, click: () => runCommand(id, win) });
  Menu.buildFromTemplate([
    item('page.siteSettings', settingsOrigin(url) !== null),
    { type: 'separator' },
    item('page.copyUrl', url !== ''),
    item('page.copyMarkdownLink', url !== ''),
  ]).popup({ window: win });
});

// An extension icon in the title bar strip: its popup, below the icon.
ipcMain.on('titlebar:extension-popup', async (event, extensionId: string, popupPath: string, anchorRect: Partial<Electron.Rectangle>) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || event.sender !== titleBarContents(win)) return;
  windowManagers.get(win.id)?.hideUi();
  // Restricted to some sites: the page's site until quit, as a click gives it in Chrome (extensionMenu.ts)
  await ensureClickAccess(win, String(extensionId));
  if (win.isDestroyed()) return;
  // The rect is in strip coordinates; openPopupWindow takes overlay ones, which start below the strip.
  const anchor = {
    x: Number(anchorRect?.x) || 0,
    y: (Number(anchorRect?.y) || 0) - titleBarInset(win),
    width: Number(anchorRect?.width) || 0,
    height: Number(anchorRect?.height) || 0,
  };
  // Not 'right': the popup grows leftwards from the icon's right edge, as in Chrome.
  if (!openPopupWindow(win, String(extensionId), String(popupPath), anchor, 'bottom left')) {
    console.error(`[Extensions] refused popup ${popupPath} for ${extensionId}`);
  }
});

ipcMain.on('hide-ui', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) windowManagers.get(win.id)?.hideUi();
});

// Sign In in the overlay's HTTP authentication prompt (httpAuth.ts)
ipcMain.on('auth:submit', (event, username: unknown, password: unknown) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) windowManagers.get(win.id)?.authSubmit(String(username ?? ''), String(password ?? ''));
});

// For paths typed as ~/… in the omnibar (preload-ui's homeDir, resolveInput.ts). Synchronous.
ipcMain.on('app:home-dir', (event) => {
  event.returnValue = app.getPath('home');
});

ipcMain.on('navigate-active-tab', (event, url) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const manager = win ? windowManagers.get(win.id) : undefined;
  if (openedOutside(url, manager)) return;
  // A folder shows no page in Electron, only an error (localFiles.ts).
  const folder = typeof url === 'string' ? localFolderName(url) : null;
  if (folder) manager?.showToast('A folder does not open in a tab', folder);
  else manager?.navigateActiveTab(url);
});

// Command palette (`>` in the Cmd+P box): a command of src/shared/commands.ts
ipcMain.on('commands:run', (event, id: unknown) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !isCommandId(id)) return;
  // Close the palette first, so that commands acting on the page (reload, DevTools) get the tab.
  windowManagers.get(win.id)?.hideUi();
  runCommand(id, win);
});

// The palette's On / Off: settings, and the title bar of the palette's own window.
ipcMain.handle('commands:states', (event) => commandStates(BrowserWindow.fromWebContents(event.sender)));

// The user's hotkeys (keyBindings.ts), set in browser://settings → Keyboard Shortcuts
ipcMain.handle('keybindings:get', () => keyBindings());
ipcMain.handle('keybindings:set', (_event, id: unknown, accelerator: unknown) => setKeyBinding(id, accelerator));
ipcMain.handle('keybindings:reset', (_event, id: unknown) => resetKeyBinding(id));
ipcMain.handle('keybindings:record', (event) => recordKeys(event.sender));
ipcMain.on('keybindings:record-cancel', (event) => cancelRecording(event.sender));

/** A hotkey changed: the menu binds it, and every page that shows hotkeys shows it. */
function keyBindingsChanged() {
  setupMenu();
  const bindings = keyBindings();
  for (const manager of allSpaces()) {
    manager.sendToUi('keybindings:changed', bindings);
    manager.sendToInternalPages('keybindings:changed', bindings);
  }
  refreshTitleBars();
}

// Find-in-page IPC Handlers
ipcMain.handle('find:query', (event, query: string, opts: FindOptions) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return (win && windowManagers.get(win.id)?.findQuery(String(query ?? ''), opts ?? { regex: false, caseSensitive: false })) || EMPTY_FIND_RESULT;
});

ipcMain.handle('find:step', (event, direction: 1 | -1) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return (win && windowManagers.get(win.id)?.findStep(direction)) || EMPTY_FIND_RESULT;
});

ipcMain.handle('find:activate', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) await windowManagers.get(win.id)?.findActivate();
});

// Go to Heading (`@` in the Cmd+P box), see pageOutline.ts
ipcMain.handle('outline:list', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return (win && windowManagers.get(win.id)?.outlineList()) || EMPTY_OUTLINE;
});

ipcMain.on('outline:preview', (event, index: number) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) windowManagers.get(win.id)?.outlinePreview(Number(index));
});

ipcMain.on('outline:accept', (event, index: number, copyLink: boolean) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) void windowManagers.get(win.id)?.outlineAccept(Number(index), copyLink === true);
});

ipcMain.on('outline:cancel', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) windowManagers.get(win.id)?.outlineCancel();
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

ipcMain.on('show-settings', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) windowManagers.get(win.id)?.showSettings();
});

// Settings IPC Handlers
ipcMain.handle('settings:get', () => browserSettings);

// browser://settings → General: Default browser (defaultBrowser.ts)
ipcMain.handle('default-browser:status', () => defaultBrowserStatus());
ipcMain.handle('default-browser:make', () => makeDefaultBrowser());

/** Store a setting and apply what needs applying now. */
function applySetting(key: string, value: any) {
  browserSettings[key] = value;
  if (key.startsWith('search')) normalizeSearchSettings(browserSettings);
  saveSettings(browserSettings);
  // Zoom is the only setting that needs immediate application to existing tabs
  if (key === 'pageZoom') {
    for (const manager of allSpaces()) {
      manager.setAllTabsZoom(value / 100);
    }
  }
  if (WEB_REQUEST_SETTINGS.includes(key)) syncWebRequestHandlers();
  if (key === 'titleBarRevealPx') setTitleBarRevealPx(value);
  if (key === 'titleBarHiddenButtons') setTitleBarHiddenButtons(value);
  if (key.startsWith('pageBorder')) applyPageBorder();
  if (key.startsWith('pageColorTone')) setPageColorTone(browserSettings.pageColorTone, browserSettings.pageColorToneDirection);
  if (key === 'titleBarColor' || key === 'titleBarCustomColor') {
    setTitleBarColor(browserSettings.titleBarColor, browserSettings.titleBarCustomColor);
  }
  if (key === 'extensionsMinimumReleaseAge') extensionUpdateSettingsChanged();
  if (key.startsWith('tab') && key in DEFAULT_SETTINGS) tabLifecycleSettingsChanged();
  // The overlay draws the backdrop behind its dialogs itself (App.tsx).
  if (key.startsWith('overlayBackdrop')) {
    for (const manager of allSpaces()) manager.sendToUi('settings:changed', key, value);
  }
  // Hidden on browser://home, shown again from browser://settings: each page follows the other
  if (key === 'hiddenRecommendations') {
    for (const manager of allSpaces()) manager.sendToInternalPages('settings:changed', key, value);
  }
}

/** Flip a boolean setting from the menu or the command palette; an open browser://settings follows. Returns the new value. */
function toggleSetting(key: string): boolean {
  const value = !browserSettings[key];
  applySetting(key, value);
  for (const manager of allSpaces()) {
    manager.sendToInternalPages('settings:changed', key, value);
  }
  return value;
}

ipcMain.on('settings:set', (_event, key: string, value: any) => {
  applySetting(key, value);
});

ipcMain.on('settings:reset', () => {
  browserSettings = { ...DEFAULT_SETTINGS };
  saveSettings(browserSettings);
  syncWebRequestHandlers();
  setTitleBarColor(browserSettings.titleBarColor, browserSettings.titleBarCustomColor);
  setTitleBarRevealPx(browserSettings.titleBarRevealPx);
  setTitleBarHiddenButtons(browserSettings.titleBarHiddenButtons);
  applyPageBorder();
  setPageColorTone(browserSettings.pageColorTone, browserSettings.pageColorToneDirection);
  extensionUpdateSettingsChanged();
  tabLifecycleSettingsChanged();
});

/** Apply the page border settings (pageBorder.ts) to every window: the views, the border's colour and the pinned strip's bottom edge. */
function applyPageBorder() {
  setPageBorder(browserSettings.pageBorderWidth, browserSettings.pageBorderRadius);
  setPageBorderColorMode(browserSettings.pageBorderColor, browserSettings.pageBorderCustomColor);
  for (const manager of allSpaces()) manager.updateBounds();
  refreshTitleBars();
}

const WINDOW_CONTROLS_MENU_ID = 'show-window-controls';

/**
 * The title bar of a window about to open: its own from the session; else that of the browser
 * window in front (⌘N, an extension's windows.create); else the one last chosen with ⌘⇧D.
 * 'pinned' puts it above the page; 'auto' slides it over the page on hover (titleBarAutoHide.ts).
 */
function newWindowTitleBar(saved?: unknown): TitleBarMode {
  if (saved === 'pinned' || saved === 'auto') return saved;
  const front = BrowserWindow.getFocusedWindow();
  const mode = front && windowManagers.has(front.id) ? titleBarModeOf(front) : 'off';
  if (mode !== 'off') return mode;
  return browserSettings.showWindowControls === false ? 'auto' : 'pinned';
}

/**
 * ⌘⇧D, the pin at the right end of the title bar: pin or hide the title bar of `win` only, and
 * remember the choice for new windows opened with no browser window in front.
 */
function toggleTitleBar(win: BrowserWindow | null) {
  const manager = win ? windowManagers.get(win.id) : undefined;
  if (win && manager) {
    const pinned = titleBarModeOf(win) !== 'pinned';
    setWindowControls(win, pinned ? 'pinned' : 'auto');
    manager.updateBounds();
    browserSettings.showWindowControls = pinned;
    saveSettings(browserSettings);
    debouncedSaveSession();
  }
  // Also from an extension popup's window, which has no title bar: Electron flipped the checkbox anyway.
  syncTitleBarMenuItem(win);
}

/** The View menu's checkbox: the title bar of the last browser window in front (kept while an extension popup is). */
let titleBarMenuChecked = true;

/** Show `win`'s title bar in the View menu's checkbox, if it is a browser window; otherwise put back the last one shown. */
function syncTitleBarMenuItem(win: BrowserWindow | null | undefined) {
  if (win && !win.isDestroyed() && windowManagers.has(win.id) && titleBarModeOf(win) !== 'off') {
    titleBarMenuChecked = titleBarModeOf(win) === 'pinned';
  }
  const item = Menu.getApplicationMenu()?.getMenuItemById(WINDOW_CONTROLS_MENU_ID);
  if (item) item.checked = titleBarMenuChecked;
}

app.on('browser-window-focus', (_event, win) => syncTitleBarMenuItem(win));

// Extensions IPC Handlers
// Task manager (overlay mode 'tasks'), see tasks.ts
ipcMain.handle('tasks:sample', (event) => sampleTasks(allSpaces(), event.sender));

ipcMain.handle('tasks:end', (_event, pid: unknown, created: unknown) =>
  endTaskProcess(Number(pid), Number(created), allSpaces()));

/** The space that has the tab: tab ids are unique across spaces. */
const spaceOfTab = (tabId: string) => allSpaces().find(m => m.hasTab(tabId));

// A tab of any space (the task manager; ⌘P's search across spaces): in its window, or a space no
// window shows comes into the asking window
ipcMain.on('tasks:open', (event, tabId: unknown) => {
  const from = BrowserWindow.fromWebContents(event.sender);
  const space = spaceOfTab(String(tabId));
  const target = space?.window() ?? from;
  if (!space || !target) return;
  if (from && from !== target) windowManagers.get(from.id)?.hideUi();
  if (!space.isAttached()) showSpace(target, space);
  target.focus();
  space.switchToTab(String(tabId));
});

// The row of spaces in the tab switcher (SpaceBar.tsx, src/main/spaces.ts)
ipcMain.handle('spaces:list', (event) => spaceRows(BrowserWindow.fromWebContents(event.sender)));

// ⌘P's search: the tabs of the other spaces, below the window's own (TabSwitcher.tsx)
ipcMain.handle('spaces:tabs', (event) => otherSpacesTabs(BrowserWindow.fromWebContents(event.sender)));

ipcMain.on('spaces:show', (event, id: unknown) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const space = spaceById(String(id));
  if (win && windowManagers.has(win.id) && space) showSpace(win, space);
});

// The row's "+": a new space, shown at once
// The row's order, dragged: the ⌃ numbers follow it
ipcMain.on('spaces:move', (_event, id: unknown, beforeId: unknown) => {
  const space = spaceById(String(id));
  if (!space) return;
  moveSpace(space, typeof beforeId === 'string' ? spaceById(beforeId) ?? null : null);
  spacesChanged();
});

ipcMain.on('spaces:new', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && windowManagers.has(win.id)) showSpace(win, makeSpace());
});

// A name and an icon (an emoji); an empty name makes the space unnamed again
ipcMain.on('spaces:edit', (_event, id: unknown, changes: unknown) => {
  const space = spaceById(String(id));
  if (!space || !changes || typeof changes !== 'object') return;
  const { name, icon, color } = changes as { name?: unknown; icon?: unknown; color?: unknown };
  if (name !== undefined) {
    const clean = cleanSpaceName(name);
    if (clean) space.space.name = clean;
    else delete space.space.name;
  }
  if (icon !== undefined) {
    const clean = cleanSpaceIcon(icon);
    if (clean) space.space.icon = clean;
    else delete space.space.icon;
  }
  if (color !== undefined) {
    const clean = cleanSpaceColor(color);
    if (clean) space.space.color = clean;
    else delete space.space.color;
    // Its window's title bar and page border take it.
    space.updateTitleBar();
  }
  spacesChanged();
});

// A tab row dropped on a space of the row: the tab goes there with its page; the switcher stays
ipcMain.on('tab:move-to-space', (event, tabId: unknown, spaceId: unknown) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const from = win && windowManagers.get(win.id);
  const target = spaceById(String(spaceId));
  if (!from || !target || target === from) return;
  if (!from.moveTabTo(target, String(tabId), true)) return;
  from.showToast(`Moved to ${target.space.name ?? 'an unnamed space'}`);
  spacesChanged();
});

ipcMain.on('spaces:delete', (event, id: unknown) => {
  const space = spaceById(String(id));
  if (space) deleteSpace(space, BrowserWindow.fromWebContents(event.sender));
});

// The system's emoji picker, for a space's icon; it types into the focused field (macOS, Windows)
ipcMain.on('ui:emoji-panel', () => {
  if (app.isEmojiPanelSupported()) app.showEmojiPanel();
});

// Close a tab of any space from the task manager's menu; the overlay stays open
ipcMain.on('tasks:close-tab', (_event, tabId: unknown) => {
  spaceOfTab(String(tabId))?.closeTabOrUnload(String(tabId), true);
});

// A list's own right-click menu (the overlay shows no default one outside text fields, see contextMenu.ts)
ipcMain.handle('ui:context-menu', (event, items: unknown) => popupListMenu(event.sender, items));

ipcMain.on('show-extensions', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) windowManagers.get(win.id)?.showExtensions();
});

ipcMain.handle('extensions:list', () => listExtensions());

ipcMain.on('extensions:open-popup', async (event, extensionId: string, popupPath: string, anchorRect?: Electron.Rectangle, alignment?: string) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  // Hide the overlay first: showing the popup then gives it focus.
  windowManagers.get(win.id)?.hideUi();
  await ensureClickAccess(win, String(extensionId));
  if (win.isDestroyed()) return;
  if (!openPopupWindow(win, extensionId, popupPath, anchorRect, alignment)) {
    console.error(`[Extensions] refused popup ${popupPath} for ${extensionId}`);
  }
});

// A click on an extension without a popup (overlay, title bar strip): action.onClicked
ipcMain.on('extensions:click', (event, extensionId: unknown) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && windowManagers.has(win.id) && isExtensionId(extensionId)) void clickExtensionAction(win, extensionId);
});

// An extension's menu (extensionMenu.ts): below its icon in the title bar strip, or at the pointer
ipcMain.on('extensions:menu', (event, extensionId: unknown, anchorRect?: Partial<Electron.Rectangle>) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !windowManagers.has(win.id) || !isExtensionId(extensionId)) return;
  // The strip's coordinates are the window's: it lies at the top of the content area
  const anchor = anchorRect && event.sender === titleBarContents(win)
    ? { x: Number(anchorRect.x) || 0, y: (Number(anchorRect.y) || 0) + (Number(anchorRect.height) || 0) }
    : undefined;
  showExtensionMenu(win, extensionId, anchor);
});

ipcMain.handle('extensions:remove', async (_event, id: string) => {
  await removeExtension(id);
  return listExtensions();
});

// browser://extensions, see installedExtensions.ts
ipcMain.handle('extensions:installed', () => listInstalledExtensions());

ipcMain.handle('extensions:set-enabled', async (_event, id: unknown, enabled: unknown) => {
  if (isExtensionId(id)) {
    // Not while Google marks it as malware (extensionUpdates.ts)
    if (enabled === true) assertMayEnable(id);
    await setExtensionEnabled(id, enabled === true);
    extensionSwitchedByUser(id);
  }
  return listInstalledExtensions();
});

// Site access, as in the extension's menu (extensionMenu.ts, extensionSiteAccess.ts). Errors reach the page.
ipcMain.handle('extensions:set-site-access', async (_event, id: unknown, mode: unknown) => {
  if (isExtensionId(id) && (mode === 'click' || mode === 'all')) await setSiteAccessModeFromPage(id, mode);
  return listInstalledExtensions();
});

ipcMain.handle('extensions:add-site', async (_event, id: unknown, input: unknown) => {
  if (isExtensionId(id)) await addSiteFromPage(id, String(input ?? ''));
  return listInstalledExtensions();
});

ipcMain.handle('extensions:remove-site', async (_event, id: unknown, rule: unknown, untilQuit: unknown) => {
  if (isExtensionId(id) && typeof rule === 'string') await removeSiteFromPage(id, rule, untilQuit === true);
  return listInstalledExtensions();
});

// Its icon in the title bar strip, or not (extensionVisibility.ts)
ipcMain.handle('extensions:set-hidden', (_event, id: unknown, hidden: unknown) => {
  if (isExtensionId(id)) setExtensionHidden(id, hidden === true);
  return listInstalledExtensions();
});

ipcMain.handle('extensions:uninstall', async (_event, id: unknown) => {
  if (isExtensionId(id)) await uninstallInstalledExtension(id);
  return listInstalledExtensions();
});

// Updates are offered, not installed unasked (extensionUpdates.ts)
ipcMain.handle('extensions:updates', () => extensionUpdatesState());

ipcMain.handle('extensions:check-updates', async () => {
  await checkExtensionUpdates();
  return extensionUpdatesState();
});

ipcMain.handle('extensions:install-update', async (_event, id: unknown) => {
  if (isExtensionId(id)) await installExtensionUpdate(id);
  return extensionUpdatesState();
});

ipcMain.handle('extensions:set-auto-update', (_event, id: unknown, on: unknown) => {
  if (isExtensionId(id)) setExtensionAutoUpdate(id, on === true);
  return extensionUpdatesState();
});

ipcMain.on('extensions:open-options', (event, id: unknown) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const url = isExtensionId(id) ? extensionOptionsUrl(id) : undefined;
  if (win && url) windowManagers.get(win.id)?.openTab(url);
});

ipcMain.on('extensions:show-in-folder', (_event, id: unknown) => {
  if (isExtensionId(id)) showExtensionInFolder(id);
});

ipcMain.on('settings:clear-browsing-data', async () => {
  forgetSessionCookies();
  try {
    await session.defaultSession.clearStorageData();
    await session.defaultSession.clearCache();
    await session.defaultSession.clearAuthCache();
    historyManager.clearAll();
    clearDownloads();
    clearArchivedTabs();
    clearClosedTabs();
    console.log('[Main] Browsing data cleared.');
  } catch (err) {
    console.error('[Main] Failed to clear browsing data:', err);
  }
});

ipcMain.on('settings:choose-download-path', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  const result = await dialog.showOpenDialog(win, {
    properties: ['openDirectory', 'createDirectory'],
    title: 'Choose download folder',
  });
  if (!result.canceled && result.filePaths.length > 0) {
    const chosen = result.filePaths[0];
    browserSettings.downloadPath = chosen;
    saveSettings(browserSettings);
    // Notify the sender (Settings tab) of the new path
    event.sender.send('settings:download-path-chosen', chosen);
  }
});

// Search engines and shortcuts, the extensions' among them (searchEngines.ts, extensionOmnibox.ts)
ipcMain.handle('search:engines', () => searchEnginesInfo(browserSettings));
// The search engine's suggestions as you type (searchSuggest.ts)
setupSearchSuggest(() => browserSettings);

// Site permissions (camera, microphone, location, …), see sitePermissions.ts
ipcMain.handle('permissions:list', () => listSitePermissions());

ipcMain.on('permissions:set', (_event, origin: string, key: string, decision: Decision | null) => {
  setSitePermission(String(origin), String(key), decision);
});

ipcMain.on('permissions:clear', () => {
  clearSitePermissions();
});

// browser://site-settings (src/shared/siteSettings.ts): one site's permissions and data, see siteData.ts
ipcMain.handle('site:details', async (event, site: unknown): Promise<SiteDetails | null> => {
  const origin = typeof site === 'string' ? settingsOrigin(site) : null;
  if (!origin) return null;
  return {
    origin,
    label: originLabel(origin),
    permissions: sitePermissionRows(origin),
    data: await siteDataInfo(origin, event.sender),
  };
});

const SITE_DATA_KINDS: readonly SiteDataKind[] = ['cookies', 'cache', 'storage'];

ipcMain.handle('site:clear', (event, site: unknown, kinds: unknown) => {
  const origin = typeof site === 'string' ? settingsOrigin(site) : null;
  const chosen = Array.isArray(kinds) ? SITE_DATA_KINDS.filter((kind) => kinds.includes(kind)) : [];
  return origin ? clearSiteData(origin, chosen, event.sender) : null;
});

ipcMain.on('site:reset-permissions', (_event, site: unknown) => {
  const origin = typeof site === 'string' ? settingsOrigin(site) : null;
  if (origin) resetSitePermissions(origin);
});

// Archived tabs (tabArchive.ts): Cmd+P finds them, browser://settings counts and clears them
ipcMain.handle('archive:list', () => listArchivedTabs());

ipcMain.on('archive:restore', (event, id: unknown) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const manager = win ? windowManagers.get(win.id) : undefined;
  const archived = manager ? takeArchivedTab(String(id)) : undefined;
  if (manager && archived) manager.restoreArchivedTab(archived);
});

ipcMain.on('archive:remove', (_event, id: unknown) => removeArchivedTab(String(id)));
ipcMain.on('archive:clear', () => clearArchivedTabs());

// Downloads (browser://downloads), see downloads.ts
ipcMain.handle('downloads:list', () => listDownloads());

ipcMain.on('downloads:action', (_event, id: string, action: unknown) => {
  if (isDownloadAction(action)) downloadAction(String(id), action);
});

ipcMain.on('downloads:clear', () => {
  clearDownloads();
});

// Horizontal swipe gesture back/forward – sender is the tab's WebContents
// Moves through Chromium's own history of the tab (see TabManager.goBackByWebContentsId), or with
// ⌥ held (`acrossTabs`) through the window's places across tabs (TabManager.moveInTimeline).

// When each tab last navigated by swipe. The swipe's inertia keeps arriving at the new
// page, and the preload must not read it as a new swipe.
const lastGestureNavAt = new WeakMap<WebContents, number>();

ipcMain.on('nav-gesture-back', (event, acrossTabs?: boolean) => {
  const wc = event.sender;
  console.log(`[nav-gesture] BACK${acrossTabs ? ' across tabs' : ''} received – wcId=${wc.id}, url=${wc.getURL()}`);
  lastGestureNavAt.set(wc, Date.now());
  for (const manager of allSpaces()) {
    if (manager.hasTabWebContents(wc.id)) {
      // A tab with nothing to go back to may close and show its opener, and a move across tabs shows
      // another tab: that page gets the inertia then.
      const shown = acrossTabs === true ? manager.moveInTimelineByGesture(-1) : manager.goBackByWebContentsId(wc.id);
      if (shown) lastGestureNavAt.set(shown, Date.now());
      break;
    }
  }
});

ipcMain.on('nav-gesture-forward', (event, acrossTabs?: boolean) => {
  const wc = event.sender;
  console.log(`[nav-gesture] FORWARD${acrossTabs ? ' across tabs' : ''} received – wcId=${wc.id}, url=${wc.getURL()}`);
  lastGestureNavAt.set(wc, Date.now());
  for (const manager of allSpaces()) {
    if (manager.hasTabWebContents(wc.id)) {
      if (acrossTabs === true) {
        const shown = manager.moveInTimelineByGesture(1);
        if (shown) lastGestureNavAt.set(shown, Date.now());
      } else {
        manager.goForwardByWebContentsId(wc.id);
      }
      break;
    }
  }
});

// A tab's page painted its first content (preload-tab): a new tab waiting under the dimmed tab
// in front comes to the front (TabManager.pendingShow).
ipcMain.on('tab:first-paint', (event) => {
  for (const manager of allSpaces()) {
    if (manager.hasTabWebContents(event.sender.id)) {
      manager.tabPainted(event.sender);
      break;
    }
  }
});

// Asked by preload-tab when a page first starts media: a tab in the background holds it until
// it is shown (src/preload/backgroundMedia.ts). Synchronous: returnValue must be set on every path.
ipcMain.on('tab:in-front', (event) => {
  let inFront = true;
  for (const manager of allSpaces()) {
    if (manager.hasTabWebContents(event.sender.id)) {
      // A tab kept awake runs as if in front: nothing of its page is held back.
      inFront = manager.isActiveTabWebContents(event.sender) || manager.isKeptAwakeWebContents(event.sender);
      break;
    }
  }
  event.returnValue = inFront;
});

// Files or links dropped on a page (src/preload/fileDrop.ts), the overlay, a browser:// page or the
// title bar (its copy in preload-ui): new tabs in that window (TabManager.openFilesAndLinks).
ipcMain.on('files:dropped', (event, payload) => {
  let manager = allSpaces().find(m => m.hasTabWebContents(event.sender.id));
  if (!manager) {
    const win = BrowserWindow.fromWebContents(event.sender);
    manager = win ? windowManagers.get(win.id) : undefined;
  }
  manager?.openFilesAndLinks(droppedItems(payload));
});

// A tab's page drew a frame after its tab was shown (preload-tab, preload-ui): a hidden tab
// waiting under the tab in front comes to the front (TabManager.pendingShow).
ipcMain.on('tab:frame', (event) => {
  for (const manager of allSpaces()) {
    if (manager.hasTabWebContents(event.sender.id)) {
      manager.tabFramed(event.sender);
      break;
    }
  }
});

// Asked by the gesture preload once per horizontal gesture: whether the tab can go back / forward,
// and the window across tabs (the swipe with ⌥ held), whether macOS allows two-finger swipe
// navigation, and how long ago the last swipe navigated.
ipcMain.handle('nav-can-navigate', (event) => {
  const wc = event.sender;
  const swipeEnabled = process.platform !== 'darwin' || systemPreferences.isSwipeTrackingFromScrollEventsEnabled();
  const navAt = lastGestureNavAt.get(wc);
  // null, not Infinity: IPC turns Infinity into null, and null < n is true in the preload.
  const sinceGestureNavMs = navAt === undefined ? null : Date.now() - navAt;
  for (const manager of allSpaces()) {
    if (manager.hasTabWebContents(wc.id)) {
      return {
        ...manager.canNavigateByWebContentsId(wc.id),
        canGoBackAcrossTabs: manager.canMoveInTimeline(-1),
        canGoForwardAcrossTabs: manager.canMoveInTimeline(1),
        swipeEnabled,
        sinceGestureNavMs,
      };
    }
  }
  return { canGoBack: false, canGoForward: false, backClosesTab: false, canGoBackAcrossTabs: false, canGoForwardAcrossTabs: false, swipeEnabled, sinceGestureNavMs };
});

/**
 * The saved spaces, and with `windows` the windows that showed them. Without (startup 'home' or
 * 'blank'), only the named spaces come back, shown by no window. Returns whether a window opened.
 */
function loadSession(windows: boolean) {
  try {
    if (fs.existsSync(SESSION_FILE)) {
      const session = readSession(JSON.parse(fs.readFileSync(SESSION_FILE, 'utf-8')) as SessionData);
      for (const state of session.spaces) {
        if (windows || state.name) makeSpace(state);
      }
      if (!windows) return false;
      for (const w of session.windows) {
        const space = spaceById(w.spaceId);
        if (space && !space.isAttached()) createWindow({ space, bounds: w.bounds, titleBar: w.titleBar });
      }
      return session.windows.length > 0;
    }
  } catch (err) {
    console.error('[Main] Failed to load session:', err);
  }
  return false;
}

app.whenReady().then(async () => {
  if (process.platform === 'darwin') {
    app.dock?.setIcon(APP_ICON);
    // Without these the About panel says "Electron" with Electron's version
    app.setAboutPanelOptions({
      applicationName: app.name,
      applicationVersion: app.getVersion(),
      version: `Electron ${process.versions.electron}`,
    });
  }
  setupCommands({
    managerFor: (win) => windowManagers.get(win.id),
    createWindow: () => createWindow(),
    openWindow: () => createWindow(),
    showSpaceByNumber: (win, n) => {
      const space = spaceByNumber(n);
      if (space) showSpace(win, space);
      return !!space;
    },
    newSpace: (win) => showSpace(win, makeSpace()),
    previousWindow: (win) => {
      const id = [...windowFocusOrder, ...windowManagers.keys()].find(id => id !== win.id && windowManagers.has(id));
      return id === undefined ? undefined : BrowserWindow.fromId(id) ?? undefined;
    },
    toggleSetting,
    setting: (key) => browserSettings[key],
    toggleTitleBar,
  });
  // A page's right-click: Open Link in New Window, Search … for Image with the default engine
  setupContextMenu({
    openInNewWindow: (url) => createWindowWithUrls([url]),
    searchEngine: () => defaultEngine(browserSettings.searchEngines, browserSettings.defaultSearchEngine),
  });
  // Before the first menu: its accelerators are the user's hotkeys
  loadKeyBindings(keyBindingsChanged);
  setupMenu();
  syncWebRequestHandlers();
  // Save paths and the list on browser://downloads, see downloads.ts
  setupDownloads({
    getSettings: () => ({
      downloadPath: typeof browserSettings.downloadPath === 'string' ? browserSettings.downloadPath : '',
      askBeforeDownload: browserSettings.askBeforeDownload === true,
      clearDataOnExit: browserSettings.clearDataOnExit === true,
    }),
    broadcast: (delta) => {
      for (const manager of allSpaces()) manager.sendToInternalPages('downloads:changed', delta);
    },
    indicator: setDownloadsIndicator,
    // A file lands on the Downloads button of the window the download came from, or a notice says
    // it where the strip does not show the button. Nothing for a tab of a space no window shows.
    started: (wc, filename) => {
      const space = wc ? allSpaces().find(m => m.hasTabWebContents(wc.id)) : undefined;
      const win = space ? space.window() : (wc && BrowserWindow.fromWebContents(wc)) ?? BrowserWindow.getFocusedWindow();
      if (!win || win.isDestroyed() || showDownloadStarted(win)) return;
      windowManagers.get(win.id)?.showToast(`Downloading ${filename}`);
    },
    // A local file Chromium does not show (localFiles.ts): the tab opened for it closes unseen, and
    // the file shows in Quick Look over the tab's window.
    openLocalFile: (filePath, wc) => {
      for (const manager of allSpaces()) {
        if (!manager.hasTabWebContents(wc.id)) continue;
        manager.closeUnloadedTab(wc);
        showLocalFile(manager.window() ?? BrowserWindow.getFocusedWindow(), filePath);
        return;
      }
      showLocalFile(BrowserWindow.fromWebContents(wc) ?? BrowserWindow.getFocusedWindow(), filePath);
    },
  });
  // The window a tab's webContents belongs to, also for tabs not on screen: where dialogs go. A
  // space no window shows has the window that showed it last.
  const windowFor = (wc: Electron.WebContents) => {
    const win = allSpaces().find(m => m.hasTabWebContents(wc.id))?.window();
    return win ?? BrowserWindow.fromWebContents(wc) ?? undefined;
  };
  // Before any tab exists: without these handlers Electron grants every permission silently
  setupSitePermissions({
    windowFor,
    onChange: () => {
      for (const manager of allSpaces()) manager.sendToInternalPages('permissions:changed');
    },
  });
  // Screen sharing (getDisplayMedia): without a handler Electron refuses it
  setupDisplayCapture({ windowFor });
  // Tabs not looked at for a while freeze, sleep and get archived (tabLifecycle.ts)
  setupTabLifecycle({ managers: allSpaces, settings: () => browserSettings });
  // Agents over MCP: only tabs the user shares (agentAccess.ts), through the socket of mcpServer.ts
  setupAgentAccess(allSpaces);
  void startAgentServer();
  // td-web's previews as textures, only with SYGN_TD_TEXTURES set
  setupTdTextures();

  // Load extensions before any tab exists, so content scripts reach restored tabs
  try {
    await setupExtensions({
      getManager: (win) => windowManagers.get(win.id),
      tabOwner,
      createWindow: createWindowWithUrls,
    });
    watchInstalledExtensions(() => {
      for (const manager of allSpaces()) manager.sendToInternalPages('extensions:changed');
    });
    // Icons hidden from the title bar strip, from an extension's menu or browser://extensions
    setHiddenExtensions(hiddenExtensions());
    watchExtensionVisibility(() => {
      setHiddenExtensions(hiddenExtensions());
      notifyExtensionsChanged();
    });
    // An extension's right-click menu, its site access and the grant of a click (extensionMenu.ts)
    setupExtensionMenu({
      getManager: (win) => windowManagers.get(win.id),
      library: extensionsLibrary,
    });
    // Rebuilds the menu now and whenever extensions load or unload
    setupExtensionCommands({
      getManager: (win) => windowManagers.get(win.id),
      library: extensionsLibrary,
      onChange: setupMenu,
      ensureClickAccess,
      sendActionClick,
    });
    // chrome.runtime.onInstalled, which Electron never fires
    setupExtensionInstallEvents(extensionsLibrary);
    // action.setIcon with runtime.getURL() paths, which the library cannot find (extensionIcons.ts)
    setupExtensionIconPaths(extensionsLibrary);
    // Offered on browser://extensions, installed only when asked or after the wait
    setupExtensionUpdates({
      minimumReleaseAgeDays: () => browserSettings.extensionsMinimumReleaseAge,
      onChange: () => {
        for (const manager of allSpaces()) manager.sendToInternalPages('extensions:changed');
        // The title bar's button: updates waiting, or extensions Google turned off
        setExtensionNotice(extensionNotice());
      },
    });
  } catch (err) {
    console.error('[Main] Extension support failed to start:', err);
  }

  // Restore session cookies saved from the previous run
  await restoreSessionCookies();

  const startupBehavior = browserSettings.startupBehavior || 'restore';

  // Before the session: new tab ids pass the ids of the closed windows kept for ⌘⇧T.
  loadClosedTabs();
  onReopenWindow(({ window }) => {
    const live = new Set(allSpaces().flatMap(m => m.getState().openOrder));
    const state = uniqueTabIds(window as ClosedWindowState, live);
    createWindow({ space: makeSpace(state), bounds: state.bounds, titleBar: state.titleBar });
  });
  onReopenSpace(({ space }, win) => {
    const live = new Set(allSpaces().flatMap(m => m.getState().openOrder));
    const reopened = makeSpace(uniqueTabIds(space as SpaceState, live));
    if (win) showSpace(win, reopened);
    else createWindow({ space: reopened });
  });

  // 'home' or 'blank': no window of the session comes back, only the named spaces; a fresh window
  // shows browser://home, our new-tab page, for 'blank' too. A link that launched us opens in a
  // window of its own instead (openFromOtherApp).
  if (!loadSession(startupBehavior === 'restore') && !waitingFromOtherApps()) {
    createWindow();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });

  // Another launch with this profile (see requestSingleInstanceLock above). Registered after
  // the session is restored, so the new window does not race the restored ones.
  app.on('second-instance', () => {
    createWindow();
    if (process.platform === 'darwin') app.focus({ steal: true });
  });

  // After the session too: a link that launched us opens in the window the session brings back.
  openFromOtherApps(openFromOtherApp);
});

/**
 * A link or file another app hands us (defaultBrowser.ts): in the window last in front, as a
 * dropped one (the links in front at once, the files once they load); with no window, in a new one.
 */
function openFromOtherApp(items: FilesAndLinks) {
  const front = [...windowFocusOrder, ...windowManagers.keys()].map(id => windowManagers.get(id)).find(m => m?.window());
  let win: BrowserWindow | null | undefined;
  if (front) {
    front.hideUi();
    front.openFilesAndLinks(items);
    win = front.window();
  } else {
    // Folders alone (none that Sygn.app claims) leave the window startup did not open.
    const urls = [...items.links, ...items.files];
    win = urls.length ? createWindowWithUrls(urls) : createWindow();
  }
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  if (process.platform === 'darwin') app.focus({ steal: true });
  win.focus();
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// Electron does not wait for a listener's promise: the process exited ~0.5 s after app.quit()
// with the work below still running, and clearDataOnExit left the history and the session
// cookies on disk (measured). So the first before-quit holds the quit, and once the work is done,
// or QUIT_WORK_TIMEOUT_MS have passed, app.quit() goes again and is let through. The other
// before-quit listeners (downloads.ts, tabCrash.ts) run on both.
const QUIT_WORK_TIMEOUT_MS = 5000;
let quitWork: 'none' | 'running' | 'done' = 'none';

app.on('before-quit', event => {
  if (quitWork === 'done') return;
  event.preventDefault();
  if (quitWork === 'running') return; // ⌘Q again meanwhile
  quitWork = 'running';

  // Clear any pending debounced save
  if (saveTimeout) clearTimeout(saveTimeout);

  // Save session state while windows are still valid (before isQuitting flag blocks it)
  saveSession();
  isQuitting = true;
  flushClosedTabs();

  const timeout = new Promise<void>(resolve =>
    setTimeout(() => {
      console.warn(`[Main] Quitting before the quit work finished (${QUIT_WORK_TIMEOUT_MS} ms).`);
      resolve();
    }, QUIT_WORK_TIMEOUT_MS).unref(),
  );
  void Promise.race([finishBeforeQuit(), timeout]).then(() => {
    historyManager.flush();
    quitWork = 'done';
    app.quit();
  });
});

// The pages of a space no window shows outlive the windows: Electron destroyed them only after the
// message loop had ended (CleanedUpAtExit), where their 'destroyed' handler closed the tab, and
// the page closeTab then made (the next tab's, or browser://home after the last) crashed the
// process (SIGTRAP in RenderProcessHostImpl, Electron 45.8; tests/e2e/workspaces.test.ts).
// Every window has closed by will-quit: close every space's pages while the loop still runs, with
// windowClosing set (discard), so their tabs stay as the session saved them.
app.on('will-quit', () => {
  for (const space of allSpaces()) space.discard();
});

async function finishBeforeQuit() {
  if (browserSettings.clearDataOnExit) {
    // The synchronous part first, so that it is done even if the rest runs out of time
    forgetSessionCookies();
    historyManager.clearAll();
    clearArchivedTabs(); // addresses and form contents; the downloads list clears itself in downloads.ts
    clearClosedTabs(); // the same, for ⌘⇧T
    try {
      await session.defaultSession.clearStorageData();
      await session.defaultSession.clearCache();
      console.log('[Main] Cleared browsing data on exit per settings.');
    } catch (err) {
      console.error('[Main] Failed to clear browsing data on exit:', err);
    }
  } else {
    // Persist session cookies so users stay logged in
    await saveSessionCookies();
  }

  // Flush all browsing data to disk
  try {
    await session.defaultSession.cookies.flushStore();
    console.log('[Main] Cookies flushed to disk.');
  } catch (err) {
    console.error('[Main] Failed to flush cookies:', err);
  }
}
