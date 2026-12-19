import { BrowserWindow } from 'electron';
import { TITLE_BAR_HEIGHT, TITLE_BAR_PAGE_URL } from './titleBarPage';
import type { AgentTabState } from './agentAccess';
import type { ExtensionNotice } from './extensionUpdates';

/**
 * Optional window controls (setting `showWindowControls`).
 *
 * The window stays frameless: `frame` cannot change on a live window, but on
 * macOS traffic lights can be shown on a frameless one with
 * setWindowButtonVisibility. Elsewhere the strip draws its own minimize,
 * maximize and close buttons (the 'minimize' / 'maximize' / 'close' actions).
 * While the strip is shown, TabManager lays every child view out below its
 * TITLE_BAR_HEIGHT. The strip is the window's own webContents, which sits under
 * all child views; it loads TITLE_BAR_PAGE_URL (titleBarPage.ts), whose
 * `app-region: drag` makes the strip the handle for moving the window. Nothing
 * overlaps the strip, so the drag region cannot swallow clicks meant for a tab.
 *
 * The strip's buttons send TitleBarActions through preload-ui
 * ('titlebar:action', handled in main.ts by TabManager.titleBarAction);
 * extension icons open popups with 'titlebar:extension-popup'. TabManager
 * reports what the strip shows through setTitleBarInfo.
 */

export type TitleBarAction =
  | 'back' | 'forward' | 'reload' | 'hard-reload' | 'stop' | 'open-url'
  | 'tabs' | 'history' | 'extensions' | 'settings' | 'extension-notice'
  | 'minimize' | 'maximize' | 'close';

export const TITLE_BAR_ACTIONS: readonly TitleBarAction[] = [
  'back', 'forward', 'reload', 'hard-reload', 'stop', 'open-url',
  'tabs', 'history', 'extensions', 'settings', 'extension-notice',
  'minimize', 'maximize', 'close',
];

export interface TitleBarInfo {
  url: string;
  /** The page's title, shown right of the URL. */
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Back closes the tab and returns to the one that opened it (TabManager.backClosesTab). */
  backClosesTab: boolean;
  /** The active tab's colour (pageColor.ts), used when the title bar colour is 'page'. */
  pageColor: string | null;
  /** Whether the active tab is shared with agents (agentAccess.ts); absent when it is not. */
  agent?: AgentTabState;
}

/** Setting `titleBarColor`: the system's light/dark grey, the active page's colour, or `titleBarCustomColor`. */
export type TitleBarColorMode = 'system' | 'page' | 'custom';

let colorMode: TitleBarColorMode = 'system';
let customColor = '#2e3440';

const shown = new WeakSet<BrowserWindow>();
/** Windows whose strip page has loaded and defines update(). */
const ready = new WeakSet<BrowserWindow>();
/** Latest info per window as JSON, kept while the strip is hidden so that showing it starts current. */
const titleBarInfo = new WeakMap<BrowserWindow, string>();

/** Windows whose maximize state the strip follows (its maximize button turns into restore). */
const watched = new WeakSet<BrowserWindow>();

/** Show or hide the drag strip, and on macOS the traffic lights. The caller re-lays out the views. */
export function setWindowControls(win: BrowserWindow, show: boolean) {
  if (win.isDestroyed() || shown.has(win) === show) return;
  if (show) shown.add(win);
  else shown.delete(win);
  ready.delete(win);
  if (process.platform === 'darwin') win.setWindowButtonVisibility(show);
  if (show && !watched.has(win)) {
    watched.add(win);
    win.on('maximize', () => pushTitleBarInfo(win));
    win.on('unmaximize', () => pushTitleBarInfo(win));
  }
  win.webContents
    .loadURL(show ? TITLE_BAR_PAGE_URL : 'about:blank')
    .then(() => {
      if (!show || !shown.has(win)) return;
      ready.add(win);
      pushTitleBarInfo(win);
    })
    // A quick off/on supersedes the previous load, which then rejects with ERR_ABORTED.
    .catch(() => {});
}

/** Space above the child views. In full screen macOS shows its own title bar on hover. */
export function titleBarInset(win: BrowserWindow): number {
  return shown.has(win) && !win.isFullScreen() ? TITLE_BAR_HEIGHT : 0;
}

/** Strips outside TabManager's windows (extension popups) that follow the colour settings. */
const colorListeners = new Set<() => void>();

/** Apply the title bar colour settings to every window. */
export function setTitleBarColor(mode: unknown, custom: unknown) {
  colorMode = mode === 'page' || mode === 'custom' ? mode : 'system';
  if (typeof custom === 'string' && /^#[0-9a-f]{6}$/i.test(custom)) customColor = custom;
  for (const win of BrowserWindow.getAllWindows()) pushTitleBarInfo(win);
  for (const listener of colorListeners) listener();
}

/**
 * A strip's background under the colour settings: null for the system light/dark grey.
 * `pageColor` is asked only in 'page' mode (it may start sampling the page).
 */
export function titleBarColor(pageColor: () => string | null): string | null {
  return colorMode === 'custom' ? customColor : colorMode === 'page' ? pageColor() : null;
}

/** Call `listener` whenever the colour settings change; returns the unsubscribe. */
export function onTitleBarColorChange(listener: () => void): () => void {
  colorListeners.add(listener);
  return () => colorListeners.delete(listener);
}

/** What the strip shows for this window; cheap to call on every navigation and load event. */
export function setTitleBarInfo(win: BrowserWindow, info: TitleBarInfo) {
  const json = JSON.stringify(info);
  if (titleBarInfo.get(win) === json) return;
  titleBarInfo.set(win, json);
  pushTitleBarInfo(win);
}

function pushTitleBarInfo(win: BrowserWindow) {
  const json = titleBarInfo.get(win);
  if (!json || !ready.has(win) || win.isDestroyed()) return;
  const info: TitleBarInfo = JSON.parse(json);
  // null: the strip's own light/dark colours. The strip picks text and icon colours for contrast.
  const color = titleBarColor(() => info.pageColor);
  const maximized = win.isMaximized();
  win.webContents
    .executeJavaScript(`update(${JSON.stringify({ ...info, color, maximized, extensionNotice })})`)
    .catch(() => {});
}

/** App-wide, the same in every window: what waits on browser://extensions (extensionUpdates.ts), null for nothing. */
let extensionNotice: ExtensionNotice | null = null;

/** Show, change or hide the strip's button for extension updates and Google's verdicts ('extension-notice'). */
export function setExtensionNotice(notice: ExtensionNotice | null) {
  if (JSON.stringify(notice) === JSON.stringify(extensionNotice)) return;
  extensionNotice = notice;
  for (const win of BrowserWindow.getAllWindows()) pushTitleBarInfo(win);
}
