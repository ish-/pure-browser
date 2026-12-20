import { app, BrowserWindow, Rectangle, screen, WebContents, webContents, WebContentsView } from 'electron';
import { altKeyDown, onAltKey } from './altKey';

/**
 * Where the link under the pointer goes, at the bottom left of the page as other browsers show it,
 * but only while ⌥/Alt is held (altKey.ts). Chromium tells the link with `update-target-url`
 * (the pointer over a link, in iframes too, or the keyboard focus on one; '' when it leaves).
 *
 * Drawn as the notices are (toast.ts): a page of its own in a transparent WebContentsView sized to
 * the hint and raised on top of the tabs, so nothing goes into the tab's page. A view takes the
 * pointer in all of its bounds, so the hint must never be under the pointer: the pointer would
 * leave the link, and the hint would go. It moves to the bottom right while the pointer is where
 * it would be, as Chrome's does. After EXPAND_MS on one link a cut address shows whole, when
 * that leaves the pointer free.
 *
 * The view is made the first time ⌥ goes down in a window and kept while the window lives (a
 * renderer of its own, as the notices'): a new page drew its first frame about a second late
 * (toast.ts, NO_BOUNDS), so the first hint of a window may come that late.
 */

export interface LinkHintHost {
  /** The page in front, while nothing covers it (no overlay open); its links are the ones told. */
  front: () => WebContents | undefined;
  /** Where that page is, in the window's content area. */
  area: () => Rectangle;
  /** Gives the keyboard back to the overlay or the tab, after a click on the hint. */
  handBackFocus: () => void;
}

/** The page's fade (its CSS); the view shrinks after it. */
const FADE_MS = 100;
/** The hint stays this long after the pointer leaves a link, so moving to the next one does not blink it. */
const LINGER_MS = 150;
/** On one link this long, a cut address shows whole. Chrome's is 1.6 s. */
const EXPAND_MS = 1600;
/** Room around the hint in the view, for its shadow. */
const PAD = 6;
/** From the page's bottom and side to the hint. */
const MARGIN = 6;
/** The pointer this close to the hint's view counts as on it. */
const NEAR_PX = 8;
/** The longest text sent to the page: data: URLs can be megabytes. */
const MAX_TEXT = 2048;
/** While no hint shows: one transparent pixel in the window's corner, so that its page stays visible (toast.ts). */
const NO_BOUNDS = { x: 0, y: 0, width: 1, height: 1 };

// No backticks in the page script below: it lives inside this template literal.
const HTML = `<!DOCTYPE html>
<meta charset="utf-8">
<style>
  html, body { margin: 0; background: transparent; overflow: hidden; user-select: none; cursor: default; }
  #hint {
    position: absolute;
    left: ${PAD}px;
    top: ${PAD}px;
    box-sizing: border-box;
    width: max-content;
    padding: 3px 8px;
    border-radius: 6px;
    background: rgba(40, 40, 40, .94);
    border: 1px solid rgba(255, 255, 255, .14);
    color: rgba(255, 255, 255, .92);
    font: 12px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    box-shadow: 0 1px 4px rgba(0, 0, 0, .3);
    white-space: pre;
    overflow: hidden;
    text-overflow: ellipsis;
    opacity: 0;
    transition: opacity ${FADE_MS}ms ease-out;
  }
  #hint.shown { opacity: 1; }
  @media (prefers-reduced-motion: reduce) { #hint { transition: none; } }
</style>
<div id="hint" dir="ltr"></div>
<script>
  const hint = document.getElementById('hint');
  /** Put in the text; returns the hint's size in CSS px, and whether the text was cut. */
  window.setHint = (text, maxWidth) => {
    hint.textContent = text;
    hint.style.maxWidth = maxWidth + 'px';
    return { width: hint.offsetWidth, height: hint.offsetHeight, cut: hint.scrollWidth > hint.clientWidth };
  };
  window.reveal = (shown) => hint.classList.toggle('shown', shown);
</script>`;

const PAGE_URL = 'data:text/html;charset=utf-8,' + encodeURIComponent(HTML);

interface HintView {
  view: WebContentsView;
  /** The page has loaded; false if it never will. */
  ready: Promise<boolean>;
}

interface Hint {
  host: LinkHintHost;
  hint?: HintView;
  shown: boolean;
  /** The text shown, or being put in; '' while none. */
  text: string;
  /** The whole address is shown (EXPAND_MS). */
  expanded: boolean;
  /** The text did not fit the narrow hint. */
  cut: boolean;
  /** Size of the hint, in DIP. */
  size: { width: number; height: number };
  /** Drops the answers of texts a newer one replaced. */
  seq: number;
  lingerTimer?: NodeJS.Timeout;
  expandTimer?: NodeJS.Timeout;
  slidOut?: NodeJS.Timeout;
  dispose: () => void;
}

const hints = new Map<BrowserWindow, Hint>();
/** The link each page last told about (`update-target-url`); '' for none. */
const targets = new WeakMap<WebContents, string>();
const watched = new WeakSet<WebContents>();
let started = false;

function watch(wc: WebContents) {
  if (watched.has(wc)) return;
  watched.add(wc);
  wc.on('update-target-url', (_event, url) => {
    targets.set(wc, url);
    for (const [win, h] of hints) if (h.host.front() === wc) update(win, h);
  });
  // A new document has nothing under the pointer until it says so.
  wc.on('did-navigate', () => {
    if (!targets.get(wc)) return;
    targets.set(wc, '');
    for (const [win, h] of hints) if (h.host.front() === wc) update(win, h);
  });
}

function startOnce() {
  if (started) return;
  started = true;
  for (const wc of webContents.getAllWebContents()) watch(wc);
  app.on('web-contents-created', (_event, wc) => watch(wc));
  onAltKey((down) => {
    for (const [win, h] of hints) {
      if (down && !h.hint && !win.isDestroyed() && win.isFocused()) h.hint = create(win, h);
      update(win, h);
    }
  });
}

/** Show `win`'s link hints while ⌥ is held. */
export function watchLinkHint(win: BrowserWindow, host: LinkHintHost) {
  if (win.isDestroyed() || hints.has(win)) return;
  startOnce();
  const relayout = () => {
    const h = hints.get(win);
    if (h?.shown) layout(win, h);
  };
  const closed = () => dispose(win);
  win.on('resize', relayout);
  win.on('enter-full-screen', relayout);
  win.on('leave-full-screen', relayout);
  win.on('closed', closed);
  hints.set(win, {
    host,
    shown: false,
    text: '',
    expanded: false,
    cut: false,
    size: { width: 0, height: 0 },
    seq: 0,
    dispose: () => {
      win.off('resize', relayout);
      win.off('enter-full-screen', relayout);
      win.off('leave-full-screen', relayout);
      win.off('closed', closed);
    },
  });
}

/** What is in front of `win` changed (a tab switch, the overlay): show its link, or none. */
export function refreshLinkHint(win: BrowserWindow) {
  const h = hints.get(win);
  if (h) update(win, h);
}

/** The webContents of `win`'s link hint, for the task manager (tasks.ts), once made. */
export function linkHintContents(win: BrowserWindow): WebContents | undefined {
  return hints.get(win)?.hint?.view.webContents;
}

/**
 * An address as the hint shows it: without user name and password, which would make
 * `https://bank.com@evil.example/` read as bank.com, and without the slash of a bare host, as
 * Chrome's. Percent-escapes read as text, unless that brings in characters that could hide or
 * reorder what the address says. The host stays as the URL parser gives it (punycode).
 */
export function displayUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw.slice(0, MAX_TEXT);
  }
  url.username = '';
  url.password = '';
  let text = url.href;
  if (url.host && url.pathname === '/' && !url.search && !url.hash && text.endsWith('/')) text = text.slice(0, -1);
  try {
    const decoded = decodeURI(text);
    if (!UNSAFE.test(decoded)) text = decoded;
  } catch {
    // A malformed escape: shown as it is
  }
  return text.slice(0, MAX_TEXT);
}

/** Control and invisible characters, bidi marks and overrides, blanks that look like nothing. */
const UNSAFE = /[\u0000-\u001f\u007f-\u00a0\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/;

/** Show the link of the page in front while ⌥ is held in the focused window, else hide. */
function update(win: BrowserWindow, h: Hint) {
  if (win.isDestroyed()) return;
  const wc = h.host.front();
  const url = altKeyDown() && win.isFocused() && wc && !wc.isDestroyed() ? targets.get(wc) ?? '' : '';
  clearTimeout(h.lingerTimer);
  if (url) {
    show(win, h, displayUrl(url));
  } else if (h.shown && altKeyDown() && win.isFocused() && wc) {
    // Off a link: wait for the next one a moment.
    h.lingerTimer = setTimeout(() => hide(win, h), LINGER_MS);
  } else {
    hide(win, h);
  }
}

function show(win: BrowserWindow, h: Hint, text: string) {
  if (text === h.text) {
    // A tab view added since may lie over it.
    if (h.shown && h.hint) raise(win, h.hint.view);
    return;
  }
  h.text = text;
  h.expanded = false;
  clearTimeout(h.expandTimer);
  h.expandTimer = setTimeout(() => {
    if (h.text !== text || !h.cut) return;
    h.expanded = true;
    void render(win, h, text);
  }, EXPAND_MS);
  void render(win, h, text);
}

/** Put `text` into the hint's page, size and place its view, and fade it in. */
async function render(win: BrowserWindow, h: Hint, text: string) {
  h.hint ??= create(win, h);
  const seq = ++h.seq;
  const current = () => seq === h.seq && hints.get(win) === h && !win.isDestroyed() && h.text === text;
  if (!(await h.hint.ready) || !current()) return;
  const wc = h.hint.view.webContents;
  const area = h.host.area();
  const zoom = wc.getZoomFactor();
  const narrow = Math.max(80, Math.min(Math.max(area.width / 3, 320), area.width / 2 - 2 * MARGIN));
  let maxWidth = h.expanded && !pointerInBand(win, h) ? area.width - 2 * MARGIN : narrow;
  maxWidth = Math.max(40, Math.floor(maxWidth / zoom));
  const size = await wc
    .executeJavaScript(`setHint(${JSON.stringify(text)}, ${maxWidth})`)
    .catch(() => null);
  if (!size || !current()) return;
  h.size = { width: Math.ceil(size.width * zoom), height: Math.ceil(size.height * zoom) };
  if (!h.expanded) h.cut = size.cut === true;
  clearTimeout(h.slidOut);
  layout(win, h);
  raise(win, h.hint.view);
  if (!h.shown) {
    h.shown = true;
    wc.executeJavaScript('reveal(true)').catch(() => {});
  }
}

/** The pointer, in `win`'s content area. */
function pointer(win: BrowserWindow) {
  const cursor = screen.getCursorScreenPoint();
  const content = win.getContentBounds();
  return { x: cursor.x - content.x, y: cursor.y - content.y };
}

function near(rect: Rectangle, p: { x: number; y: number }) {
  return p.x >= rect.x - NEAR_PX && p.x < rect.x + rect.width + NEAR_PX
    && p.y >= rect.y - NEAR_PX && p.y < rect.y + rect.height + NEAR_PX;
}

/** The pointer is level with the hint, where the whole address would cover it. */
function pointerInBand(win: BrowserWindow, h: Hint) {
  const area = h.host.area();
  const p = pointer(win);
  const top = area.y + area.height - MARGIN - h.size.height - PAD;
  return p.y >= top - NEAR_PX && p.y < area.y + area.height + NEAR_PX;
}

/** At the bottom left of the page, or the bottom right while the pointer is where it would be. */
function layout(win: BrowserWindow, h: Hint) {
  if (!h.hint) return;
  const area = h.host.area();
  const width = h.size.width + 2 * PAD;
  const height = h.size.height + 2 * PAD;
  const y = area.y + area.height - MARGIN - h.size.height - PAD;
  const left = { x: area.x + MARGIN - PAD, y, width, height };
  const right = { x: area.x + area.width - MARGIN - h.size.width - PAD, y, width, height };
  h.hint.view.setBounds(near(left, pointer(win)) ? right : left);
}

/** On top of every other view. Adding a child again only reorders it. */
function raise(win: BrowserWindow, view: WebContentsView) {
  const children = win.contentView.children;
  if (children[children.length - 1] !== view) win.contentView.addChildView(view);
}

function hide(win: BrowserWindow, h: Hint) {
  clearTimeout(h.lingerTimer);
  clearTimeout(h.expandTimer);
  h.text = '';
  h.seq++;
  if (!h.shown || !h.hint) return;
  h.shown = false;
  const { view } = h.hint;
  if (view.webContents.isDestroyed()) return;
  view.webContents.executeJavaScript('reveal(false)').catch(() => {});
  // Shrunk once the fade has drawn its last frame, which the view shows first when it grows again.
  h.slidOut = setTimeout(() => {
    if (!h.shown && hints.get(win) === h && !win.isDestroyed()) view.setBounds(NO_BOUNDS);
  }, FADE_MS + 50);
}

function create(win: BrowserWindow, h: Hint): HintView {
  const view = new WebContentsView({
    webPreferences: { transparent: true, nodeIntegration: false, contextIsolation: true },
  });
  view.setBackgroundColor('#00000000');
  view.setBounds(NO_BOUNDS);
  win.contentView.addChildView(view);
  // Only a click focuses it: it goes, and the keyboard goes back to what is in front.
  view.webContents.on('focus', () => setImmediate(() => {
    if (hints.get(win) !== h || view.webContents.isDestroyed() || !view.webContents.isFocused()) return;
    hide(win, h);
    h.host.handBackFocus();
  }));
  return { view, ready: view.webContents.loadURL(PAGE_URL).then(() => true, () => false) };
}

function dispose(win: BrowserWindow) {
  const h = hints.get(win);
  if (!h) return;
  hints.delete(win);
  clearTimeout(h.lingerTimer);
  clearTimeout(h.expandTimer);
  clearTimeout(h.slidOut);
  h.dispose();
  if (!h.hint) return;
  const wc = h.hint.view.webContents;
  if (!win.isDestroyed()) win.contentView.removeChildView(h.hint.view);
  // A view's webContents outlives its window unless closed.
  if (!wc.isDestroyed()) wc.close();
}
