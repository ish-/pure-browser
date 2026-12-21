import { BaseWindow, BrowserWindow, dialog, session } from 'electron';
import * as path from 'path';
import { ElectronChromeExtensions } from 'electron-chrome-extensions';
import { installChromeWebStore } from 'electron-chrome-web-store';
import { openExtensionPopup, type PopupAnchorRect } from './extensionPopup';
import { extensionsDir, uninstallInstalledExtension } from './installedExtensions';
import { asksForAllSites, prepareOnLoad } from './extensionSiteAccess';
import { setupExtensionOmnibox } from './extensionOmnibox';
import type { TabManager } from './TabManager';

/**
 * Chrome extension support: chrome.* APIs from electron-chrome-extensions,
 * install/update from the Chrome Web Store via electron-chrome-web-store.
 *
 * Extensions live in the default session, next to every tab and the overlay.
 * The overlay lists their actions in the 'extensions' UI mode (Cmd+Shift+E).
 */

export interface ExtensionsHost {
  /** The TabManager that owns the given window, if any. */
  getManager(win: BaseWindow): TabManager | undefined;
  /** The space a tab belongs to (TabManager's tabOwner): extensions keep a hidden space's tabs in the window that showed it last. */
  tabOwner(wc: Electron.WebContents): TabManager | undefined;
  /** Open a new browser window showing the given URLs as tabs. */
  createWindow(urls: string[], bounds?: Partial<Electron.Rectangle>): BrowserWindow;
}

export interface ExtensionInfo {
  id: string;
  name: string;
  version: string;
  /** Has a toolbar action (MV3 `action` / MV2 `browser_action`). */
  hasAction: boolean;
}

/** The parts of the library's (unexported) PopupView we use. */
interface LibraryPopup {
  browserWindow?: BrowserWindow;
  parent?: BaseWindow;
  extensionId: string;
  destroy(): void;
}

export const CHROME_WEB_STORE_URL = 'https://chromewebstore.google.com/';

let extensions: ElectronChromeExtensions | null = null;

/**
 * Our own addTab/selectTab calls echo back through the library's selectTab
 * hook (it calls impl.selectTab whenever the active tab changes). While we
 * are the ones telling the library, ignore that echo.
 */
let syncDepth = 0;
function syncing<T>(fn: () => T): T {
  syncDepth++;
  try {
    return fn();
  } finally {
    syncDepth--;
  }
}

function windowFor(host: ExtensionsHost, windowId?: number): BrowserWindow {
  const byId = typeof windowId === 'number' ? BrowserWindow.fromId(windowId) : null;
  return byId || BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || host.createWindow([]);
}

async function confirmInstall(details: {
  localizedName: string;
  manifest: chrome.runtime.Manifest;
  icon: Electron.NativeImage;
  browserWindow?: BrowserWindow;
}): Promise<{ action: 'allow' | 'deny' }> {
  const manifest = details.manifest as chrome.runtime.Manifest & { host_permissions?: string[] };
  const permissions = [...(manifest.permissions ?? []), ...(manifest.host_permissions ?? [])].map(String);
  const options: Electron.MessageBoxOptions = {
    type: 'question',
    buttons: ['Add extension', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    message: `Add “${details.localizedName}”?`,
    detail: [
      permissions.length > 0 ? `It can:\n${permissions.map((p) => `• ${p}`).join('\n')}` : '',
      // The default of extensionSiteAccess.ts
      asksForAllSites(manifest) ? 'It asks for every site: it will read and change a site only when you click it there, until you allow more in its menu or on browser://extensions.' : '',
    ].filter(Boolean).join('\n\n') || undefined,
    icon: details.icon.isEmpty() ? undefined : details.icon,
  };
  const { response } = details.browserWindow
    ? await dialog.showMessageBox(details.browserWindow, options)
    : await dialog.showMessageBox(options);
  return { action: response === 0 ? 'allow' : 'deny' };
}

export async function setupExtensions(host: ExtensionsHost): Promise<void> {
  const ses = session.defaultSession;

  extensions = new ElectronChromeExtensions({
    session: ses,

    async createTab(details) {
      const win = windowFor(host, details.windowId);
      const manager = host.getManager(win);
      const wc = manager?.openTabForExtension(details.url || 'browser://home', details.active !== false);
      if (!wc) throw new Error('Sygn: could not create tab');
      return [wc, win];
    },

    // The tab's own space, which the window may no longer show (spaces.ts): its active tab changes there.
    selectTab(wc, win) {
      if (syncDepth > 0) return;
      (host.tabOwner(wc) ?? host.getManager(win))?.switchToTabByWebContentsId(wc.id);
    },

    removeTab(wc, win) {
      (host.tabOwner(wc) ?? host.getManager(win))?.closeTabByWebContentsId(wc.id);
    },

    async createWindow(details) {
      const urls = details.url ? (Array.isArray(details.url) ? details.url : [details.url]) : [];
      return host.createWindow(urls, {
        x: details.left,
        y: details.top,
        width: details.width,
        height: details.height,
      });
    },

    removeWindow(win) {
      if (!win.isDestroyed()) win.close();
    },
  });

  // chrome.omnibox's calls, before any extension loads: workers call setDefaultSuggestion as they start
  setupExtensionOmnibox(extensions, host);

  // Extension icons in the overlay are served from crx://extension-icon/…
  ElectronChromeExtensions.handleCRXProtocol(ses);

  // `browser` → patched `chrome` in extension contexts (see the preload for why).
  const compatPreload = path.join(__dirname, '../preload/preload-extension-compat.js');
  for (const type of ['service-worker', 'frame'] as const) {
    ses.registerPreloadScript({ id: `sygn-webext-compat-${type}`, type, filePath: compatPreload });
  }

  // chrome.action.openPopup() from an extension makes the library create its own
  // popup: frameless, unmovable, closing on blur. Keep it invisible, take its URL
  // as soon as the page commits (the library shows it on the first layout, which
  // comes later) and reopen it as a regular window. The overlay does not go
  // through here: it calls openPopupWindow directly, so the page loads once.
  // The library then logs ERR_FAILED for the load we cut short; that is expected.
  extensions.on('browser-action-popup-created', (popup: LibraryPopup) => {
    const libraryWindow = popup.browserWindow;
    const parent = popup.parent ? BrowserWindow.fromId(popup.parent.id) : null;
    if (!libraryWindow || !parent) return;
    libraryWindow.setOpacity(0);
    libraryWindow.webContents.once('did-navigate', (_event, url) => {
      // Not from inside this webContents' own event.
      setImmediate(() => {
        popup.destroy();
        if (parent.isDestroyed()) return;
        host.getManager(parent)?.hideUi();
        openExtensionPopup({ parent, extensionId: popup.extensionId, url });
      });
    });
  });

  // Before anything loads: every load gets the manifest its site access gives it (extensionSiteAccess.ts)
  prepareOnLoad(ses.extensions, extensionsDir());

  try {
    await installChromeWebStore({
      session: ses,
      beforeInstall: confirmInstall,
      // Its updater installs whatever it finds, unasked and unverified: extensionUpdates.ts offers them instead
      autoUpdate: false,
    });
  } catch (err) {
    console.error('[Extensions] Chrome Web Store setup failed:', err);
  }

  const loaded = ses.extensions.getAllExtensions();
  console.log(`[Extensions] Loaded ${loaded.length}: ${loaded.map((e) => `${e.name} ${e.version}`).join(', ') || '—'}`);
}

/**
 * Open an extension's action popup as a window (overlay → Enter).
 * `popupPath` is the action's popup for the active tab, as browserAction state
 * reports it; resolved like the library's getPopupUrl, and only ever to a page
 * of that same extension.
 */
export function openPopupWindow(
  parent: BrowserWindow,
  extensionId: string,
  popupPath: string,
  anchorRect?: PopupAnchorRect,
  alignment?: string,
): boolean {
  if (!session.defaultSession.extensions.getExtension(extensionId)) return false;
  const origin = `chrome-extension://${extensionId}`;
  let url: URL;
  try {
    url = new URL(popupPath, `${origin}/`);
  } catch {
    return false;
  }
  // URL.origin is "null" for non-special schemes, so compare the parts.
  if (url.protocol !== 'chrome-extension:' || url.host !== extensionId) return false;
  openExtensionPopup({ parent, extensionId, url: url.href, anchorRect, alignment });
  return true;
}

/** The library instance, for what its public API does not cover (see extensionCommands.ts). */
export function extensionsLibrary(): unknown {
  return extensions;
}

/** Make a tab's webContents visible to chrome.tabs / chrome.windows. */
export function trackTab(wc: Electron.WebContents, win: BaseWindow) {
  if (!extensions || wc.isDestroyed()) return;
  syncing(() => extensions!.addTab(wc, win));
}

/**
 * A tab that moved to another window with its page (TabManager.moveTabTo): chrome.tabs and
 * chrome.windows place it there. The library has no API for this, nor Chrome's tabs.onDetached /
 * onAttached, so its internal map changes (not public API). Removing the tab and adding it again
 * would not do: each addTab makes the library observe the page once more, and every event of
 * chrome.tabs and chrome.webNavigation for it would then come twice.
 */
export function moveTrackedTab(wc: Electron.WebContents, win: BaseWindow) {
  const store = (extensions as unknown as { ctx?: { store?: LibraryStore } } | null)?.ctx?.store;
  if (!store?.tabs.has(wc)) return;
  store.tabToWindow.set(wc, win);
  store.addWindow(win);
}

/** The parts of the library's tab store that moveTrackedTab uses. */
interface LibraryStore {
  tabs: Set<Electron.WebContents>;
  tabToWindow: WeakMap<Electron.WebContents, BaseWindow>;
  addWindow(win: BaseWindow): void;
}

/** Tell extensions which tab is now active in its window. */
export function markActiveTab(wc: Electron.WebContents) {
  if (!extensions || wc.isDestroyed()) return;
  syncing(() => extensions!.selectTab(wc));
}

/** chrome.contextMenus items for a right-click in a tab. */
export function getExtensionContextMenuItems(wc: Electron.WebContents, params: Electron.ContextMenuParams): Electron.MenuItem[] {
  if (!extensions) return [];
  try {
    return extensions.getContextMenuItems(wc, params);
  } catch {
    // The library throws for webContents it does not track (e.g. the overlay).
    return [];
  }
}

export function listExtensions(): ExtensionInfo[] {
  return session.defaultSession.extensions.getAllExtensions().map((ext) => {
    const manifest = ext.manifest as { action?: unknown; browser_action?: unknown };
    return {
      id: ext.id,
      name: ext.name,
      version: ext.version,
      hasAction: Boolean(manifest.action || manifest.browser_action),
    };
  });
}

export async function removeExtension(id: string): Promise<void> {
  await uninstallInstalledExtension(id);
}
