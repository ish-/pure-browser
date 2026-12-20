import { app, BrowserWindow, screen, WebContents, webContents, WebContentsView } from 'electron';
import * as path from 'path';
import { TITLE_BAR_HEIGHT, TITLE_BAR_PAGE_URL, TITLE_BAR_SLIDE_MS } from './titleBarPage';

/**
 * The auto-hiding title bar, the window's title bar while `showWindowControls` is off (mode 'auto'
 * in windowControls.ts): the strip of titleBarPage.ts in a transparent WebContentsView of its own,
 * which slides down over the page while the pointer is at the top of the window and slides away
 * once the pointer has left it for a while. The pinned strip is the window's own webContents,
 * under every child view, and pushes the views down; this one lies on top of the tabs and the
 * overlay, and the views keep the whole content area.
 *
 * Electron has no pointer-move event outside a page, and a page cannot tell about the pointer over
 * its iframes or over the overlay, so main polls screen.getCursorScreenPoint every POLL_MS while a
 * window with this strip is focused or shows it.
 *
 * ⌥/Alt held keeps the strip from coming, so that the top of the page stays at hand. Electron
 * cannot ask the keyboard for its modifiers either: the key is followed through the key events of
 * every webContents of the app (`before-input-event`), which come only while the app is in front.
 *
 * Electron 45 takes draggable regions from the frontmost visible view at the point
 * (NativeWindow::NonClientHitTest), so the shown strip moves the window, and the hidden one
 * (setVisible(false)) leaves the top of the page to the page.
 */

const POLL_MS = 50;
/** Limits of the setting `titleBarRevealPx`. */
const REVEAL_PX_MIN = 4;
const REVEAL_PX_MAX = 100;
/** How far below the strip the pointer may go before it counts as gone. */
const KEEP_PX = 16;
/** How long the pointer must stay away from the strip before it leaves. */
const HIDE_AFTER_MS = 3000;

interface Strip {
  view: WebContentsView;
  shown: boolean;
  /** Since when the pointer has been away from the shown strip. */
  awaySince?: number;
  /**
   * The pointer came to the top with ⌥ held: no strip until it leaves the top and comes back, so
   * that letting go of ⌥ does not slide the strip over what the pointer is on.
   */
  held: boolean;
  /** Hides the view once the strip has slid out. */
  slidOut?: NodeJS.Timeout;
  /** Gives the keyboard back to the overlay or the tab (TabManager), for the strip has nothing to type into. */
  handBackFocus: () => void;
  /** Removes the window listeners. */
  dispose: () => void;
}

const strips = new Map<BrowserWindow, Strip>();
let poll: NodeJS.Timeout | undefined;
let started = false;

/**
 * The pointer this close to the top of the content area, in a focused window, brings the strip:
 * in the middle third of the window's width; the outer thirds, nearer the window's buttons and
 * the page's own corners, take half of it. Setting `titleBarRevealPx`.
 */
let revealPx = 32;

/** Apply the setting `titleBarRevealPx`. */
export function setTitleBarRevealPx(px: unknown) {
  const n = Number(px);
  if (Number.isFinite(n)) revealPx = Math.min(REVEAL_PX_MAX, Math.max(REVEAL_PX_MIN, Math.round(n)));
}

/** ⌥/Alt is down, as the key events of the app's pages last told. */
let altDown = false;
const altWatched = new WeakSet<WebContents>();

function watchAlt(wc: WebContents) {
  if (altWatched.has(wc)) return;
  altWatched.add(wc);
  wc.on('before-input-event', (_event, input) => {
    altDown = input.key === 'Alt' ? input.type === 'keyDown' : input.alt;
  });
}

/** App-wide listeners, once: the poll wakes with a window, ⌥ is followed in every page. */
function startOnce() {
  if (started) return;
  started = true;
  app.on('browser-window-focus', wake);
  for (const wc of webContents.getAllWebContents()) watchAlt(wc);
  app.on('web-contents-created', (_event, wc) => watchAlt(wc));
  // Its release may come while another app has the keyboard.
  app.on('browser-window-blur', () => { altDown = false; });
}

/**
 * Give `win` the auto-hiding strip. `onLoad` gets its webContents once the strip page has loaded
 * and defines update(); `handBackFocus` is called whenever the strip takes the keyboard (a click).
 */
export function startAutoHide(win: BrowserWindow, onLoad: (wc: WebContents) => void, handBackFocus: () => void) {
  if (win.isDestroyed() || strips.has(win)) return;
  startOnce();
  const view = new WebContentsView({
    webPreferences: {
      transparent: true,
      // As for the pinned strip: browserAPI.titleBar* and window.browserAction
      preload: path.join(__dirname, '../preload/preload-ui.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  view.setBackgroundColor('#00000000');
  view.setVisible(false);
  win.contentView.addChildView(view);

  const layout = () => {
    if (!win.isDestroyed()) view.setBounds({ x: 0, y: 0, width: win.getContentBounds().width, height: TITLE_BAR_HEIGHT });
  };
  const closed = () => stopAutoHide(win);
  layout();
  win.on('resize', layout);
  win.on('closed', closed);
  strips.set(win, {
    view,
    shown: false,
    held: false,
    handBackFocus,
    dispose: () => {
      win.off('resize', layout);
      win.off('closed', closed);
    },
  });

  view.webContents.on('focus', () => setImmediate(() => {
    if (!view.webContents.isDestroyed() && view.webContents.isFocused()) handBackFocus();
  }));
  view.webContents
    .loadURL(`${TITLE_BAR_PAGE_URL}#autohide`)
    .then(() => { if (strips.get(win)?.view === view) onLoad(view.webContents); })
    // Closed before it loaded (the mode changed again)
    .catch(() => {});
  wake();
}

/** Take the auto-hiding strip away from `win`. */
export function stopAutoHide(win: BrowserWindow) {
  const strip = strips.get(win);
  if (!strip) return;
  strips.delete(win);
  clearTimeout(strip.slidOut);
  strip.dispose();
  const wc = strip.view.webContents;
  if (!wc.isDestroyed() && wc.isFocused()) strip.handBackFocus();
  if (!win.isDestroyed()) {
    win.contentView.removeChildView(strip.view);
    if (strip.shown && process.platform === 'darwin') win.setWindowButtonVisibility(false);
  }
  // A view's webContents outlives its window unless closed.
  if (!wc.isDestroyed()) wc.close();
}

/** The webContents of `win`'s auto-hiding strip, if it has one. */
export function autoHideContents(win: BrowserWindow): WebContents | undefined {
  return strips.get(win)?.view.webContents;
}

/** Poll while a window with the strip is focused or shows it. */
function wake() {
  if (!poll && strips.size > 0) poll = setInterval(tick, POLL_MS);
}

function tick() {
  const cursor = screen.getCursorScreenPoint();
  const now = Date.now();
  let busy = false;
  for (const [win, strip] of strips) {
    if (win.isDestroyed()) continue;
    const focused = win.isFocused();
    const area = win.getContentBounds();
    const x = cursor.x - area.x;
    const y = cursor.y - area.y;
    const across = x >= 0 && x < area.width;
    const middle = x >= area.width / 3 && x < (area.width * 2) / 3;
    const atTop = across && y >= 0 && y < (middle ? revealPx : revealPx / 2);
    // In full screen macOS brings its own title bar and menu bar down over the top.
    const usable = win.isVisible() && !win.isMinimized() && !win.isFullScreen();
    if (!strip.shown) {
      if (!atTop) strip.held = false;
      else if (altDown) strip.held = true;
      else if (usable && focused && !strip.held) show(win, strip);
    } else if (!usable) {
      hide(win, strip);
    } else if (across && y >= 0 && y < TITLE_BAR_HEIGHT + KEEP_PX) {
      strip.awaySince = undefined;
      raise(win, strip);
    } else if (now - (strip.awaySince ??= now) >= HIDE_AFTER_MS) {
      hide(win, strip);
    } else {
      raise(win, strip);
    }
    busy ||= focused || strip.shown;
  }
  if (!busy) {
    clearInterval(poll);
    poll = undefined;
  }
}

/**
 * Keep the shown strip the topmost child: the overlay and tab views that come in front
 * (TabManager adds them last) would cover it. Adding a child again only reorders it.
 */
function raise(win: BrowserWindow, strip: Strip) {
  const children = win.contentView.children;
  if (children[children.length - 1] !== strip.view) win.contentView.addChildView(strip.view);
}

function show(win: BrowserWindow, strip: Strip) {
  strip.shown = true;
  strip.awaySince = undefined;
  clearTimeout(strip.slidOut);
  raise(win, strip);
  strip.view.setVisible(true);
  if (process.platform === 'darwin') win.setWindowButtonVisibility(true);
  // After setVisible: a hidden page would skip the transition.
  strip.view.webContents.executeJavaScript('window.reveal?.(true)').catch(() => {});
}

function hide(win: BrowserWindow, strip: Strip) {
  strip.shown = false;
  strip.awaySince = undefined;
  if (process.platform === 'darwin') win.setWindowButtonVisibility(false);
  const wc = strip.view.webContents;
  if (wc.isDestroyed()) return;
  wc.executeJavaScript('window.reveal?.(false)').catch(() => {});
  // Hidden once the slide has drawn its last frame, which the view shows first when it shows again.
  strip.slidOut = setTimeout(() => {
    if (!strip.shown) strip.view.setVisible(false);
  }, TITLE_BAR_SLIDE_MS + 50);
  if (wc.isFocused()) strip.handBackFocus();
}
