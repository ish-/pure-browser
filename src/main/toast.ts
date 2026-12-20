import { BrowserWindow, WebContents, WebContentsView } from 'electron';
import { TITLE_BAR_HEIGHT } from './titleBarPage';
import { titleBarInset } from './windowControls';

/**
 * A short notice at the top right of a window, for actions whose effect the window does not show
 * (Copy URL, Pin Tab, a setting from the palette, Back with nothing to go back to, a link opened
 * in a background tab). They show one through TabManager.showToast; src/main/commands.ts decides
 * for the commands.
 *
 * The notice is a page of its own in a transparent WebContentsView, sized to the notice and
 * raised on top of the tabs and the overlay, as the auto-hiding title bar is
 * (titleBarAutoHide.ts): nothing goes into the tab's page, and a view takes the clicks in all of
 * its bounds, so it covers nothing but the notice. A click on it dismisses it and hands the
 * keyboard back. A newer notice replaces the one shown.
 *
 * The view lives as long as its window and is made before the first notice (prepareToast): a
 * new view's page, like one shown again after a while hidden, drew its first frame about a
 * second late (see NO_BOUNDS). That costs the window a renderer of its own, ~19 MB footprint
 * (measured on macOS, as the title bar strip's ~16 MB).
 */

export interface Toast {
  text: string;
  /** A second, dimmer line: what was copied, the site shared. Cut with an ellipsis when long. */
  detail?: string;
}

const SHOW_MS = 1800;
const SHOW_WITH_DETAIL_MS = 2800;
/** The page's fade (FADE_MS in its CSS); the view hides after it. */
const FADE_MS = 160;
/** Room around the notice in the view, for its shadow. */
const PAD = 12;
/**
 * From the right edge of the window, and from the bottom of the title bar strip, to the notice.
 * The strip's height is kept free in both of its modes, so the notice stays in one place and the
 * auto-hiding strip, raised on top of every view, never slides over it. Not in full screen without
 * the pinned strip.
 */
const MARGIN = 12;
const MAX_WIDTH = 480;
/**
 * Bounds of the view while no notice shows: one transparent pixel in the window's corner, so
 * that its page stays visible. Hidden with setVisible(false) for a few seconds, or parked at
 * 0×0, the page drew nothing for about a second after it was shown again (no
 * requestAnimationFrame until visibilityState turned 'visible'), and the notice came that late.
 */
const NO_BOUNDS = { x: 0, y: 0, width: 1, height: 1 };

// No backticks in the page script below: it lives inside this template literal.
const HTML = `<!DOCTYPE html>
<meta charset="utf-8">
<style>
  html, body { margin: 0; background: transparent; overflow: hidden; user-select: none; cursor: default; }
  #toast {
    position: absolute;
    left: ${PAD}px;
    top: ${PAD}px;
    box-sizing: border-box;
    width: max-content;
    padding: 7px 14px;
    border-radius: 10px;
    background: rgba(40, 40, 40, .94);
    border: 1px solid rgba(255, 255, 255, .14);
    color: rgba(255, 255, 255, .92);
    font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    box-shadow: 0 3px 10px rgba(0, 0, 0, .3);
    opacity: 0;
    transform: translateX(12px);
    transition: opacity ${FADE_MS}ms ease-out, transform ${FADE_MS}ms ease-out;
  }
  #toast.shown { opacity: 1; transform: none; }
  #text, #detail { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #text { color: #fff; font-weight: 500; }
  #detail { color: rgba(255, 255, 255, .6); font-size: 12px; }
  #detail:empty { display: none; }
  /* The same notice again (Back twice with nothing to go back to): it shows it was heard. */
  @keyframes bump { 50% { transform: scale(1.04); } }
  #toast.bump { animation: bump 180ms ease-out; }
  @media (prefers-reduced-motion: reduce) {
    #toast { transition: none; }
    #toast.bump { animation: none; }
  }
</style>
<div id="toast"><div id="text"></div><div id="detail"></div></div>
<script>
  const toast = document.getElementById('toast');
  /** Put in the text; returns the notice's size in CSS px, whatever the viewport. */
  window.setToast = (text, detail, maxWidth) => {
    document.getElementById('text').textContent = text;
    document.getElementById('detail').textContent = detail;
    toast.style.maxWidth = maxWidth + 'px';
    return { width: toast.offsetWidth, height: toast.offsetHeight };
  };
  window.reveal = (shown) => toast.classList.toggle('shown', shown);
  window.bump = () => {
    toast.classList.remove('bump');
    void toast.offsetWidth;
    toast.classList.add('bump');
  };
</script>`;

const PAGE_URL = 'data:text/html;charset=utf-8,' + encodeURIComponent(HTML);

interface ToastView {
  view: WebContentsView;
  /** The page has loaded; false if it never will. */
  ready: Promise<boolean>;
  shown: boolean;
  /** Size of the notice shown, in DIP. */
  size: { width: number; height: number };
  /** Drops the answers of notices a newer one replaced. */
  seq: number;
  hideTimer?: NodeJS.Timeout;
  slidOut?: NodeJS.Timeout;
  /** Gives the keyboard back to the overlay or the tab (TabManager), after a click on the notice. */
  handBackFocus: () => void;
  dispose: () => void;
}

const views = new Map<BrowserWindow, ToastView>();

/** The webContents of `win`'s notices, for the task manager (tasks.ts). */
export function toastContents(win: BrowserWindow): WebContents | undefined {
  return views.get(win)?.view.webContents;
}

/** Make `win`'s notice view ahead of its first notice, which then shows at once. */
export function prepareToast(win: BrowserWindow) {
  if (!win.isDestroyed() && !views.has(win)) create(win);
}

/** Show `toast` at the bottom of `win`, replacing the one shown. */
export function showToast(win: BrowserWindow, toast: Toast, handBackFocus: () => void) {
  if (win.isDestroyed()) return;
  const t = views.get(win) ?? create(win);
  t.handBackFocus = handBackFocus;
  const seq = ++t.seq;
  const current = () => seq === t.seq && views.get(win) === t && !win.isDestroyed();
  void (async () => {
    if (!(await t.ready) || !current()) return;
    const wc = t.view.webContents;
    const maxWidth = Math.max(160, Math.min(MAX_WIDTH, win.getContentBounds().width - 2 * MARGIN));
    const size = await wc
      .executeJavaScript(`setToast(${JSON.stringify(toast.text)}, ${JSON.stringify(toast.detail ?? '')}, ${maxWidth})`)
      .catch(() => null);
    if (!size || !current()) return;
    const zoom = wc.getZoomFactor();
    t.size = { width: Math.ceil(size.width * zoom), height: Math.ceil(size.height * zoom) };
    layout(win, t);
    raise(win, t);
    clearTimeout(t.slidOut);
    if (t.shown) {
      wc.executeJavaScript('bump()').catch(() => {});
    } else {
      t.shown = true;
      wc.executeJavaScript('reveal(true)').catch(() => {});
    }
    clearTimeout(t.hideTimer);
    t.hideTimer = setTimeout(() => hide(win, t), toast.detail ? SHOW_WITH_DETAIL_MS : SHOW_MS);
  })();
}

function create(win: BrowserWindow): ToastView {
  const view = new WebContentsView({
    webPreferences: { transparent: true, nodeIntegration: false, contextIsolation: true },
  });
  view.setBackgroundColor('#00000000');
  view.setBounds(NO_BOUNDS);
  win.contentView.addChildView(view);

  const relayout = () => {
    if (t.shown) layout(win, t);
  };
  const closed = () => dispose(win);
  win.on('resize', relayout);
  // In full screen the strip's place is kept free only while the pinned strip shows (layout).
  win.on('enter-full-screen', relayout);
  win.on('leave-full-screen', relayout);
  win.on('closed', closed);

  const t: ToastView = {
    view,
    ready: view.webContents.loadURL(PAGE_URL).then(() => true, () => false),
    shown: false,
    size: { width: 0, height: 0 },
    seq: 0,
    handBackFocus: () => {},
    dispose: () => {
      win.off('resize', relayout);
      win.off('enter-full-screen', relayout);
      win.off('leave-full-screen', relayout);
      win.off('closed', closed);
    },
  };
  views.set(win, t);

  // Only a click focuses the notice: it goes, and the keyboard goes back to what is in front.
  view.webContents.on('focus', () => setImmediate(() => {
    if (views.get(win) !== t || view.webContents.isDestroyed() || !view.webContents.isFocused()) return;
    hide(win, t);
    t.handBackFocus();
  }));
  return t;
}

/** At the top right, under the title bar strip's place: the notice and its shadow only. */
function layout(win: BrowserWindow, t: ToastView) {
  const { width } = win.getContentBounds();
  // In full screen the auto-hiding strip does not come, and the pinned one goes while a page is in full screen.
  const top = (win.isFullScreen() && !titleBarInset(win) ? 0 : TITLE_BAR_HEIGHT) + MARGIN;
  const w = t.size.width + 2 * PAD;
  const h = t.size.height + 2 * PAD;
  t.view.setBounds({ x: Math.max(0, width - MARGIN - t.size.width - PAD), y: top - PAD, width: w, height: h });
}

/** On top of every other view. Adding a child again only reorders it. */
function raise(win: BrowserWindow, t: ToastView) {
  const children = win.contentView.children;
  if (children[children.length - 1] !== t.view) win.contentView.addChildView(t.view);
}

function hide(win: BrowserWindow, t: ToastView) {
  clearTimeout(t.hideTimer);
  if (!t.shown) return;
  t.shown = false;
  const wc = t.view.webContents;
  if (wc.isDestroyed()) return;
  wc.executeJavaScript('reveal(false)').catch(() => {});
  // Shrunk once the fade has drawn its last frame, which the view shows first when it grows again.
  t.slidOut = setTimeout(() => {
    if (!t.shown && views.get(win) === t) t.view.setBounds(NO_BOUNDS);
  }, FADE_MS + 50);
}

function dispose(win: BrowserWindow) {
  const t = views.get(win);
  if (!t) return;
  views.delete(win);
  clearTimeout(t.hideTimer);
  clearTimeout(t.slidOut);
  t.dispose();
  const wc = t.view.webContents;
  if (!win.isDestroyed()) {
    if (!wc.isDestroyed() && wc.isFocused()) t.handBackFocus();
    win.contentView.removeChildView(t.view);
  }
  // A view's webContents outlives its window unless closed.
  if (!wc.isDestroyed()) wc.close();
}
