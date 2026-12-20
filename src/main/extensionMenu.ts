import { BrowserWindow, Menu, MenuItem, session, type BaseWindow, type MenuItemConstructorOptions } from 'electron';
import { localizer } from './extensionLocale';
import {
  addSiteRule, asksForSites, asksForUrl, grantUntilQuit, hasAccess, originalManifest, removeSiteRule, restoreSiteAccess,
  setSiteAccess, setSiteAccessMode, siteAccess, siteOf, snapshotSiteAccess, type SiteAccess,
} from './extensionSiteAccess';
import { isExtensionHidden, setExtensionHidden } from './extensionVisibility';
import { extensionDir, extensionOptionsUrl, loadExtensionAgain, notifyExtensionsChanged, reloadExtension } from './installedExtensions';
import type { TabManager } from './TabManager';

/**
 * An extension's own menu, from a right click on its icon in the title bar strip or on its row in
 * the Extensions overlay (Cmd+Shift+E): its name (its homepage), its chrome.contextMenus items for
 * the action, "This Can Read and Change Site Data" as in Chrome and Arc, Hide from Title Bar,
 * Options, Manage Extension. It replaces electron-chrome-extensions' own menu
 * (BrowserActionAPI.activateContextMenu). browser://extensions sets the same things (the
 * `extensions:*` handlers in main.ts call the page functions below).
 *
 * Site access (extensionSiteAccess.ts) changes by loading the extension again with a narrowed
 * manifest, which restarts it; from the menu, the page in front loads again when the change
 * concerns it, so the extension's content scripts run there (or stop). A click on a restricted
 * extension gives it the page's site until quit, as Chrome gives it the tab, at the same price.
 */

export interface ExtensionMenuHost {
  getManager(win: BaseWindow): TabManager | undefined;
  /** The electron-chrome-extensions instance (extensions.ts). */
  library(): unknown;
}

/** The parts of electron-chrome-extensions' internals used here, not public API (see extensionCommands.ts). */
interface LibraryInternals {
  ctx?: {
    router?: { listeners?: Map<string, Array<{ extensionId: string }>> };
    store?: {
      getActiveTabFromWindow(win: BaseWindow): Electron.WebContents | undefined;
      buildMenuItems(extensionId: string, menuType: string): Electron.MenuItem[];
    };
  };
  api?: {
    browserAction?: {
      activateClick(details: { eventType: 'click'; extensionId: string; tabId: number; anchorRect: Electron.Rectangle }): void;
    };
  };
}

/** Chrome's help on extensions; its "Let extensions read and change site data" names these choices. */
const SITE_ACCESS_HELP_URL = 'https://support.google.com/chrome_webstore/answer/2664769';
/** How long an extension loaded again may take to listen for action.onClicked. */
const LISTEN_TIMEOUT_MS = 3000;

let host: ExtensionMenuHost | null = null;
const internals = () => (host?.library() ?? null) as LibraryInternals | null;

/** Click grants under way: a second click waits for the first instead of finding the extension unloaded. */
const granting = new Map<string, Promise<boolean>>();

export function setupExtensionMenu(h: ExtensionMenuHost) {
  host = h;
}

function loaded(id: string) {
  return session.defaultSession.extensions.getExtension(id);
}

/** The manifest as published (manifest.json is narrowed while restricted). */
function publishedManifest(ext: Electron.Extension): any {
  return originalManifest(ext.path) ?? ext.manifest;
}

function displayName(ext: Electron.Extension): string {
  return localizer(ext.path, ext.manifest)(ext.name) || ext.id;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Resolves once the extension listens for `eventName` through the library's router, or after the timeout. */
function whenListening(id: string, eventName: string): Promise<void> {
  const deadline = Date.now() + LISTEN_TIMEOUT_MS;
  return new Promise((resolve) => {
    const attempt = () => {
      const listeners = internals()?.ctx?.router?.listeners;
      if (!listeners || listeners.get(eventName)?.some((l) => l.extensionId === id) || Date.now() >= deadline) resolve();
      else setTimeout(attempt, 50);
    };
    attempt();
  });
}

/* ────── Changing site access ────── */

/**
 * Apply `change` to the saved site access and load the extension with it, if it is on. If it does
 * not load, the old state is put back and loaded, and the error thrown. Resolves with whether the
 * extension was loaded again.
 */
async function changeSiteAccess(id: string, change: () => void): Promise<boolean> {
  const ext = loaded(id);
  const snapshot = snapshotSiteAccess(id);
  change();
  if (!ext) {
    // Off: its manifest follows when it is turned on (prepareOnLoad)
    notifyExtensionsChanged();
    return false;
  }
  try {
    return await reloadExtension(id);
  } catch (err) {
    console.error(`[Extensions] ${ext.name}: site access not changed:`, err);
    restoreSiteAccess(id, snapshot);
    await loadExtensionAgain(id, ext.path).catch((again) => console.error(`[Extensions] ${ext.name} did not load again:`, again));
    throw err;
  }
}

/**
 * A change from the menu or a click, for the page in front of `win`: that page loads again when
 * the extension had or now has access to it. Resolves with whether the extension was loaded again;
 * null when that failed, which a notice told.
 */
async function changeForPage(win: BrowserWindow, id: string, change: (url: string | undefined, manifest: any) => void): Promise<boolean | null> {
  const ext = loaded(id);
  const manager = host?.getManager(win);
  if (!ext || !manager) return null;
  const manifest = publishedManifest(ext);
  const url = manager.activeTabInfo()?.url;
  const asks = asksForUrl(manifest, url);
  const before = asks && hasAccess(id, url, manifest);
  try {
    const reloaded = await changeSiteAccess(id, () => change(url, manifest));
    // Its content scripts reach the page, or leave it, only with a new document
    if (reloaded && (before || (asks && hasAccess(id, url, manifest)))) manager.reloadActiveTab();
    return reloaded;
  } catch (err) {
    manager.showToast(`${displayName(ext)}: site access not changed`, errorText(err));
    return null;
  }
}

async function chooseSiteAccess(win: BrowserWindow, id: string, access: SiteAccess) {
  const ext = loaded(id);
  const manager = host?.getManager(win);
  if (!ext || !manager) return;
  const site = siteOf(manager.activeTabInfo()?.url);
  const reloaded = await changeForPage(win, id, (url, manifest) => setSiteAccess(id, access, url, manifest));
  if (reloaded === null) return;
  const name = displayName(ext);
  const text =
    access === 'all' ? `${name} can read and change all sites`
    : access === 'site' ? `${name} can read and change ${site}`
    : `${name} can read and change ${site ?? 'a site'} when you click it`;
  manager.showToast(text, reloaded ? 'The extension restarted to apply this' : undefined);
}

/**
 * Before the action of a restricted extension runs on a page it asks for but may not read: give it
 * the page's site until quit. Resolves with whether the extension was loaded again for it (its
 * worker then needs a moment to listen for action.onClicked).
 */
export function ensureClickAccess(win: BrowserWindow, id: string): Promise<boolean> {
  const running = granting.get(id);
  if (running) return running;
  const ext = loaded(id);
  const manager = host?.getManager(win);
  const url = manager?.activeTabInfo()?.url;
  if (!ext || !manager) return Promise.resolve(false);
  const manifest = publishedManifest(ext);
  if (hasAccess(id, url, manifest) || !asksForUrl(manifest, url)) return Promise.resolve(false);
  const task = changeForPage(win, id, (pageUrl, m) => grantUntilQuit(id, pageUrl, m)).then((reloaded) => {
    if (reloaded) manager.showToast(`${displayName(ext)} can read and change ${siteOf(url)} until you quit`, 'The extension restarted to get it');
    return reloaded === true;
  });
  granting.set(id, task);
  return task.finally(() => granting.delete(id));
}

/** action.onClicked for an extension without a popup, as the library sends it, with the window's active tab. */
export async function sendActionClick(win: BrowserWindow, id: string, reloaded: boolean) {
  if (reloaded) await whenListening(id, 'browserAction.onClicked');
  const lib = internals();
  const browserAction = lib?.api?.browserAction;
  if (!browserAction) throw new Error('electron-chrome-extensions internals changed: no api.browserAction');
  if (win.isDestroyed() || !loaded(id)) return;
  const tab = lib?.ctx?.store?.getActiveTabFromWindow(win);
  browserAction.activateClick({ eventType: 'click', extensionId: id, tabId: tab?.id ?? -1, anchorRect: { x: 0, y: 0, width: 0, height: 0 } });
}

/** A click on an extension without a popup (title bar strip, Extensions overlay). */
export async function clickExtensionAction(win: BrowserWindow, id: string) {
  try {
    await sendActionClick(win, id, await ensureClickAccess(win, id));
  } catch (err) {
    console.error(`[Extensions] click on ${id} failed:`, err);
  }
}

/* ────── From browser://extensions (on or off; the extension restarts if it is on) ────── */

/** The published manifest and name of an installed extension, on or off. */
function installed(id: string): { manifest: any; name: string } {
  const dir = extensionDir(id);
  const manifest = dir ? originalManifest(dir) : null;
  if (!dir || !manifest) throw new Error('The extension is not installed');
  return { manifest, name: localizer(dir, manifest)(manifest.name ?? id) || id };
}

/** When you click it, or on all sites. On specific sites is adding a site. */
export async function setSiteAccessModeFromPage(id: string, mode: 'click' | 'all') {
  installed(id);
  await changeSiteAccess(id, () => setSiteAccessMode(id, mode));
}

/** Allow a site as typed (example.com, *.example.com, a URL); throws with what is wrong with it. */
export async function addSiteFromPage(id: string, input: string) {
  const { manifest, name } = installed(id);
  let rule = '';
  await changeSiteAccess(id, () => {
    rule = addSiteRule(id, input, manifest, name);
  });
  return rule;
}

/** Take away an allowed site, or one a click gave it until quit. */
export async function removeSiteFromPage(id: string, rule: string, untilQuit: boolean) {
  const { manifest } = installed(id);
  await changeSiteAccess(id, () => removeSiteRule(id, rule, untilQuit, manifest));
}

/* ────── The menu ────── */

function siteAccessItem(win: BrowserWindow, ext: Electron.Extension, url: string | undefined): MenuItemConstructorOptions {
  const manifest = publishedManifest(ext);
  if (!asksForSites(manifest)) return { label: "This Can't Read or Change Site Data", enabled: false };
  const current = siteAccess(ext.id, url, manifest);
  const site = siteOf(url);
  const choose = (access: SiteAccess) => () => void chooseSiteAccess(win, ext.id, access);
  return {
    label: 'This Can Read and Change Site Data',
    submenu: [
      { label: 'When You Click the Extension', type: 'checkbox', checked: current === 'click', click: choose('click') },
      {
        label: `On ${site ?? 'This Site'}`,
        type: 'checkbox',
        checked: current === 'site',
        // Only a site it asks for, as in Chrome
        enabled: asksForUrl(manifest, url),
        click: choose('site'),
      },
      { label: 'On All Sites', type: 'checkbox', checked: current === 'all', click: choose('all') },
      { type: 'separator' },
      { label: 'Learn more about site access', click: () => host?.getManager(win)?.openTab(SITE_ACCESS_HELP_URL) },
    ],
  };
}

/**
 * Show the menu of extension `id` in `win`: below `anchor` (window coordinates, the icon in the
 * title bar strip), or at the pointer.
 */
export function showExtensionMenu(win: BrowserWindow, id: string, anchor?: { x: number; y: number }) {
  const ext = loaded(id);
  const manager = host?.getManager(win);
  if (!ext || !manager) return;
  const manifest = publishedManifest(ext);
  const url = manager.activeTabInfo()?.url;
  const homepage = typeof manifest.homepage_url === 'string' && /^https?:/.test(manifest.homepage_url)
    ? manifest.homepage_url
    : `https://chromewebstore.google.com/detail/${id}`;
  const optionsUrl = extensionOptionsUrl(id);
  const hasAction = Boolean(manifest.action || manifest.browser_action || manifest.page_action);
  const hidden = isExtensionHidden(id);

  let ownItems: Electron.MenuItem[] = [];
  try {
    ownItems = internals()?.ctx?.store?.buildMenuItems(id, 'browser_action') ?? [];
  } catch (err) {
    console.error(`[Extensions] ${ext.name}: its menu items failed:`, err);
  }

  const menu = new Menu();
  const add = (item: MenuItemConstructorOptions | MenuItem) => menu.append(item instanceof MenuItem ? item : new MenuItem(item));
  add({ label: displayName(ext), click: () => manager.openTab(homepage) });
  add({ type: 'separator' });
  if (ownItems.length > 0) {
    ownItems.forEach(add);
    add({ type: 'separator' });
  }
  add(siteAccessItem(win, ext, url));
  add({ type: 'separator' });
  // The overlay and browser://extensions still list a hidden one: that is where it comes back from
  if (hasAction) add({ label: hidden ? 'Show in Title Bar' : 'Hide from Title Bar', click: () => setExtensionHidden(id, !hidden) });
  add({ label: 'Options', enabled: Boolean(optionsUrl), click: () => optionsUrl && manager.openTab(optionsUrl) });
  add({ label: 'Manage Extension', click: () => manager.openTab('browser://extensions') });
  menu.popup(anchor ? { window: win, x: Math.round(anchor.x), y: Math.round(anchor.y) } : { window: win });
}
