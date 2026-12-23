import { BrowserWindow, WebContents } from 'electron';
import { STRIP_PADDING, TITLE_BAR_HEIGHT, TITLE_BAR_PAGE_URL, titleBarTips } from './titleBarPage';
import { autoHideContents, startAutoHide, stopAutoHide } from './titleBarAutoHide';
import { pageBorderColor, pageBorderWidth, setPageBorderColor } from './pageBorder';
import { inPageFullScreen, watchPageFullScreen } from './pageFullScreen';
import { isToneDirection, toneColor, ToneDirection } from './colorTone';
import type { AgentTabState } from './agentAccess';
import type { ExtensionNotice } from './extensionUpdates';
import type { DownloadsIndicator } from './downloads';
import { isTitleBarButtonId, TitleBarButtonId } from '../shared/titleBarButtons';
import type { FileKind } from '../shared/address';

/**
 * Window controls: the strip pinned above the page (mode 'pinned'), or the strip of
 * titleBarAutoHide.ts (mode 'auto'), which slides over the page from the top on hover. Each window
 * has its own, flipped by ⌘⇧D (toggleTitleBar in main.ts). Mode 'off' is only where a window starts.
 *
 * The window stays frameless: `frame` cannot change on a live window, but on
 * macOS traffic lights can be shown on a frameless one with
 * setWindowButtonVisibility. Elsewhere the strip draws its own minimize,
 * maximize and close buttons (the 'minimize' / 'maximize' / 'close' actions).
 * While the strip is shown, TabManager lays every child view out below it
 * (titleBarInset: TITLE_BAR_HEIGHT, less up to STRIP_PADDING above a page border). The strip is the window's own webContents, which sits under
 * all child views; it loads TITLE_BAR_PAGE_URL (titleBarPage.ts), whose
 * `app-region: drag` makes the strip the handle for moving the window. Nothing
 * overlaps the strip, so the drag region cannot swallow clicks meant for a tab.
 *
 * The strip's buttons send TitleBarActions through preload-ui
 * ('titlebar:action', handled in main.ts by TabManager.titleBarAction, from titleBarContents only);
 * extension icons open popups with 'titlebar:extension-popup'. TabManager
 * reports what the strip shows through setTitleBarInfo.
 */

export type TitleBarAction =
  | 'back' | 'forward' | 'reload' | 'hard-reload' | 'stop' | 'open-url' | 'close-tab'
  | 'tabs' | 'new-tab' | 'pin-tab' | 'history' | 'downloads' | 'extensions' | 'settings' | 'pin-title-bar' | 'extension-notice'
  | 'minimize' | 'maximize' | 'close';

export const TITLE_BAR_ACTIONS: readonly TitleBarAction[] = [
  'back', 'forward', 'reload', 'hard-reload', 'stop', 'open-url', 'close-tab',
  'tabs', 'new-tab', 'pin-tab', 'history', 'downloads', 'extensions', 'settings', 'pin-title-bar', 'extension-notice',
  'minimize', 'maximize', 'close',
];

export interface TitleBarInfo {
  /** The active tab's address as shown: a local file as its path (src/shared/address.ts). */
  url: string;
  /** The page's title, shown right of the URL. */
  title: string;
  /** The page's icon (favicon.ts), a data URL, shown left of the title; absent without one (a globe then). */
  favicon?: string;
  /** A local file's kind (src/shared/address.ts): its icon instead of the globe, and the file name bold in the path. */
  file?: FileKind;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Back closes the tab and returns to the one that opened it (TabManager.backClosesTab). */
  backClosesTab: boolean;
  /** The active tab is pinned (TabData.pinned): the Pin Tab button shows it filled. */
  pinned: boolean;
  /** The active tab's colour (pageColor.ts), used when the title bar colour is 'page'. */
  pageColor: string | null;
  /** Whether the active tab is shared with agents (agentAccess.ts); absent when it is not. */
  agent?: AgentTabState;
  /** The colour of the space the window shows (spaces.ts): the strip and the page border take it, whatever the colour settings say. */
  spaceColor?: string;
}

/** Setting `titleBarColor`: the system's light/dark grey, the active page's colour, or `titleBarCustomColor`. */
export type TitleBarColorMode = 'system' | 'page' | 'custom';

let colorMode: TitleBarColorMode = 'system';
let customColor = '#2e3440';
/** Settings pageColorTone (0 – MAX_TONE % lighter or darker) and pageColorToneDirection, for the page's colour (colorTone.ts). */
const MAX_TONE = 30;
let toneAmount = 0;
let toneDirection: ToneDirection = 'auto';

/** No strip (a new window), the strip above the views, or the strip that slides over them on hover (titleBarAutoHide.ts). */
export type TitleBarMode = 'off' | 'pinned' | 'auto';

const modes = new WeakMap<BrowserWindow, TitleBarMode>();
/** Per window, the webContents whose strip page has loaded and defines update(). */
const ready = new WeakMap<BrowserWindow, WebContents>();
/** Per window, what gives the keyboard back to the overlay or the tab when the auto-hiding strip takes it (TabManager). */
const focusHandlers = new WeakMap<BrowserWindow, () => void>();
/** Latest info per window as JSON, kept while the strip is hidden so that showing it starts current. */
const titleBarInfo = new WeakMap<BrowserWindow, string>();

/**
 * The window's own page while the strip is not pinned: empty, so the window's background shows,
 * which is the page border's colour (pageBorder.ts). Not about:blank: Chromium paints that dark
 * (#121212, measured) while the system is in dark mode, over the background. Without a page there
 * is no renderer to measure what shows; with one, the border shows the colour (measured).
 */
const BACKDROP_URL = 'data:text/html;charset=utf-8,';

/** Windows whose maximize and full screen states the strip follows (its maximize button turns into restore). */
const watched = new WeakSet<BrowserWindow>();

/** Show, hide or auto-hide the drag strip, and on macOS the traffic lights. The caller re-lays out the views. */
export function setWindowControls(win: BrowserWindow, mode: TitleBarMode) {
  const was = modes.get(win) ?? 'off';
  if (win.isDestroyed() || was === mode) return;
  modes.set(win, mode);
  ready.delete(win);
  // Before TabManager's listeners: main.ts sets the controls of a new window first.
  watchPageFullScreen(win);
  if (was === 'auto') stopAutoHide(win);
  // While auto, the traffic lights come and go with the strip (titleBarAutoHide.ts).
  if (process.platform === 'darwin') win.setWindowButtonVisibility(mode === 'pinned');
  if (mode !== 'off' && !watched.has(win)) {
    watched.add(win);
    win.on('maximize', () => pushTitleBarInfo(win));
    win.on('unmaximize', () => pushTitleBarInfo(win));
    // No traffic lights and no page border in full screen: the strip starts at the left edge and is whole.
    win.on('enter-full-screen', () => pushTitleBarInfo(win));
    win.on('leave-full-screen', () => pushTitleBarInfo(win));
  }
  const loaded = (wc: WebContents) => {
    if (modes.get(win) !== mode) return;
    ready.set(win, wc);
    pushTitleBarInfo(win);
  };
  if (mode !== 'off') {
    win.webContents
      .loadURL(mode === 'pinned' ? TITLE_BAR_PAGE_URL : BACKDROP_URL)
      .then(() => { if (mode === 'pinned') loaded(win.webContents); })
      // A quick off/on supersedes the previous load, which then rejects with ERR_ABORTED.
      .catch(() => {});
  }
  if (mode === 'auto') startAutoHide(win, loaded, () => focusHandlers.get(win)?.());
}

/**
 * Space above the child views: the pinned strip's, in full screen too, as Chrome keeps its toolbar
 * there (macOS slides its menu bar over it at the top edge). None while a page is in full screen.
 */
export function titleBarInset(win: BrowserWindow): number {
  return modes.get(win) === 'pinned' && !inPageFullScreen(win) ? pinnedStripHeight(win) : 0;
}

/**
 * The pinned strip's height: TITLE_BAR_HEIGHT, less the room under its buttons that a page border
 * below takes, as far as it reaches. The buttons stay where they are, level with the traffic
 * lights, which cannot move on a frameless window (setWindowButtonPosition did nothing, measured).
 * Whatever the border's colour, so the page does not move when the colour follows the page.
 */
function pinnedStripHeight(win: BrowserWindow): number {
  return TITLE_BAR_HEIGHT - Math.min(STRIP_PADDING, pageBorderWidth(win));
}

/** `win`'s title bar now: 'off' until setWindowControls first runs for it. */
export function titleBarModeOf(win: BrowserWindow): TitleBarMode {
  return modes.get(win) ?? 'off';
}

/** The webContents hosting `win`'s strip, the only one whose 'titlebar:*' messages count; undefined while off. */
export function titleBarContents(win: BrowserWindow): WebContents | undefined {
  const mode = modes.get(win);
  return mode === 'pinned' ? win.webContents : mode === 'auto' ? autoHideContents(win) : undefined;
}

/** Call `handler` when the auto-hiding strip takes the keyboard, which it has no use for. */
export function onTitleBarFocus(win: BrowserWindow, handler: () => void) {
  focusHandlers.set(win, handler);
}

/** Strips outside TabManager's windows (extension popups) that follow the colour settings. */
const colorListeners = new Set<() => void>();

/** Apply the title bar colour settings to every window. */
export function setTitleBarColor(mode: unknown, custom: unknown) {
  colorMode = mode === 'page' || mode === 'custom' ? mode : 'system';
  if (typeof custom === 'string' && /^#[0-9a-f]{6}$/i.test(custom)) customColor = custom;
  refreshColors();
}

/** Apply the settings pageColorTone and pageColorToneDirection to the strips and page borders that match the page. */
export function setPageColorTone(amount: unknown, direction: unknown) {
  toneAmount = typeof amount === 'number' && Number.isFinite(amount) ? Math.max(0, Math.min(MAX_TONE, amount)) : 0;
  toneDirection = isToneDirection(direction) ? direction : 'auto';
  refreshColors();
}

function refreshColors() {
  for (const win of BrowserWindow.getAllWindows()) pushTitleBarInfo(win);
  for (const listener of colorListeners) listener();
}

/** A page's colour as the title bar and the page border show it: a little lighter or darker under pageColorTone. */
function tonedPageColor(color: string | null): string | null {
  return color ? toneColor(color, toneAmount, toneDirection) : null;
}

/**
 * A strip's background under the colour settings: null for the system light/dark grey.
 * `pageColor` is asked only in 'page' mode (it may start sampling the page).
 */
export function titleBarColor(pageColor: () => string | null): string | null {
  return colorMode === 'custom' ? customColor : colorMode === 'page' ? tonedPageColor(pageColor()) : null;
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
  if (!json || win.isDestroyed()) return;
  const info: TitleBarInfo = JSON.parse(json);
  // null: the strip's own light/dark colours. The strip picks text and icon colours for contrast.
  // A space's colour comes before the settings.
  const color = info.spaceColor ?? titleBarColor(() => info.pageColor);
  // The border around the page (pageBorder.ts): this colour, or its own setting's, whether the strip shows or not.
  setPageBorderColor(win, info.spaceColor ?? pageBorderColor(color, () => tonedPageColor(info.pageColor)));
  const wc = ready.get(win);
  if (!wc || wc.isDestroyed()) return;
  const maximized = win.isMaximized();
  // Tooltips carry the hotkeys, which the user may have rebound since the strip loaded (keyBindings.ts).
  const tips = titleBarTips();
  const framed = pageBorderWidth(win) > 0;
  const stripHeight = pinnedStripHeight(win);
  const fullScreen = win.isFullScreen();
  wc
    .executeJavaScript(`update(${JSON.stringify({ ...info, color, maximized, extensionNotice, extensionKeys, hiddenExtensions, hidden: hiddenButtons, tips, framed, stripHeight, fullScreen, downloads })})`)
    .catch(() => {});
}

/** The hotkeys or the page border changed: every strip follows. */
export function refreshTitleBars() {
  for (const win of BrowserWindow.getAllWindows()) pushTitleBarInfo(win);
}

/** App-wide: the buttons unchecked in Settings (setting `titleBarHiddenButtons`, src/shared/titleBarButtons.ts). */
let hiddenButtons: TitleBarButtonId[] = [];

/** Apply the setting `titleBarHiddenButtons` to every window's strip. */
export function setTitleBarHiddenButtons(value: unknown) {
  const next = Array.isArray(value) ? value.filter(isTitleBarButtonId) : [];
  if (JSON.stringify(next) === JSON.stringify(hiddenButtons)) return;
  hiddenButtons = next;
  for (const win of BrowserWindow.getAllWindows()) pushTitleBarInfo(win);
}

/** App-wide, the same in every window: what waits on browser://extensions (extensionUpdates.ts), null for nothing. */
let extensionNotice: ExtensionNotice | null = null;

/** Show, change or hide the strip's button for extension updates and Google's verdicts ('extension-notice'). */
export function setExtensionNotice(notice: ExtensionNotice | null) {
  if (JSON.stringify(notice) === JSON.stringify(extensionNotice)) return;
  extensionNotice = notice;
  for (const win of BrowserWindow.getAllWindows()) pushTitleBarInfo(win);
}

/** App-wide: each extension's hotkeys (extensionKeys in extensionCommands.ts), shown in its icon's tooltip. */
let extensionKeys: Record<string, string[]> = {};

/** The extensions' hotkeys changed (the menu was built again): their icons' tooltips follow. */
export function setExtensionKeys(keys: Record<string, string[]>) {
  if (JSON.stringify(keys) === JSON.stringify(extensionKeys)) return;
  extensionKeys = keys;
  for (const win of BrowserWindow.getAllWindows()) pushTitleBarInfo(win);
}

/** App-wide: extensions whose icon the strip leaves out (extensionVisibility.ts). */
let hiddenExtensions: string[] = [];

/** An extension was hidden from the title bar or shown again: every strip follows. */
export function setHiddenExtensions(ids: string[]) {
  if (JSON.stringify(ids) === JSON.stringify(hiddenExtensions)) return;
  hiddenExtensions = ids;
  for (const win of BrowserWindow.getAllWindows()) pushTitleBarInfo(win);
}

/** App-wide: what the Downloads button shows (downloads.ts): the running downloads' progress. */
let downloads: DownloadsIndicator = { progress: -1, paused: false };

/**
 * The downloads moved on: every strip's Downloads button follows. Several times a second while
 * bytes arrive, so only the button is sent (showDownloads), not the whole update().
 */
export function setDownloadsIndicator(state: DownloadsIndicator) {
  downloads = state;
  const call = `showDownloads(${JSON.stringify(state)})`;
  for (const win of BrowserWindow.getAllWindows()) {
    const wc = ready.get(win);
    if (wc && !wc.isDestroyed()) wc.executeJavaScript(call).catch(() => {});
  }
}

/**
 * A download started from `win`: its Downloads button shows a file landing in it, if the strip is
 * pinned and shows the button. False when nothing showed it, so the caller tells it otherwise.
 */
export function showDownloadStarted(win: BrowserWindow): boolean {
  const wc = ready.get(win);
  if (modes.get(win) !== 'pinned' || !wc || wc.isDestroyed()) return false;
  if (hiddenButtons.includes('downloads') || inPageFullScreen(win)) return false;
  wc.executeJavaScript('downloadStarted()').catch(() => {});
  return true;
}
