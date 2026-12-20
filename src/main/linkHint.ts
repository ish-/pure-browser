import { app, BrowserWindow, Rectangle, screen, WebContents, webContents, WebContentsView } from 'electron';
import { addressText } from '../shared/address';
import { altKeyDown, onAltKey, onlyAltDown } from './altKey';
import { probeAt, Probe, ProbedForm, ProbedHeading, ProbedImage, ProbeRect } from './elementProbe';

/**
 * While ⌥/Alt is held (altKey.ts), what is under the pointer, at the bottom left of the page as
 * other browsers show a link's address:
 * - a link: its address, whether it is open in a tab or when it was visited, another site, an
 *   ad (rel="sponsored"), the file name it downloads as; mailto: and tel: as words;
 * - a form's submit button: where the form goes, warning when a password would go unencrypted
 *   or to another site;
 * - an image: its address, size, format, file size and alt text;
 * - a heading the page can link to: the link to it.
 * ⌥-click on it then goes to the tab where the link is open, copies a link to a place on the page,
 * or opens the image in a background tab, and the page gets no click; the hint says which.
 * Elsewhere ⌥-click goes to the page as usual.
 *
 * Chromium tells the link with `update-target-url` (the pointer over a link, in iframes too, or
 * the keyboard focus on one; '' when it leaves). The rest comes from asking the page what is at
 * the pointer (elementProbe.ts), every POLL_MS while ⌥ is held in the focused window: main has
 * no pointer events of the page.
 *
 * Drawn as the notices are (toast.ts): a page of its own in a transparent WebContentsView sized to
 * the hint and raised on top of the tabs, so nothing goes into the tab's page. A view takes the
 * pointer in all of its bounds, so the hint must never be under the pointer: the pointer would
 * leave the link, and the hint would go. It moves to the bottom right while the pointer is where
 * it would be, as Chrome's does. After EXPAND_MS on one thing a cut line shows whole, when that
 * leaves the pointer free.
 *
 * The view is made the first time ⌥ goes down in a window and kept while the window lives (a
 * renderer of its own, as the notices'): a new page drew its first frame about a second late
 * (toast.ts, NO_BOUNDS), so the first hint of a window may come that late.
 */

export interface LinkHintHost {
  /** The page in front, while nothing covers it (no overlay open). */
  front: () => WebContents | undefined;
  /** Where that page is, in the window's content area. */
  area: () => Rectangle;
  /** Gives the keyboard back to the overlay or the tab, after a click on the hint. */
  handBackFocus: () => void;
  /** The window's tabs, for "Open in tab". */
  tabs: () => { id: string; url: string; title: string }[];
  /** Bring tab `id` and its window to the front. */
  showTab: (id: string) => void;
  /** The last visit to exactly `url`, from the history. */
  lastVisit: (url: string) => { time: number; count: number } | undefined;
  /** Open `url` in a background tab opened from the tab in front, and tell so. */
  openInBackground: (url: string) => void;
  /** Copy `text` and tell so with `notice`. */
  copy: (text: string, notice: string) => void;
}

type Tone = 'main' | 'info' | 'warn' | 'action';

interface Line {
  text: string;
  tone: Tone;
}

interface Subject {
  lines: Line[];
  /** What ⌥-click does, on which part of the window (content DIP). */
  action?: { run: () => void; rect: Rectangle };
}

/** How often the page is asked what is under the pointer while ⌥ is held. */
const POLL_MS = 50;
/** The page is asked again this often with the pointer still: it may scroll or change under it. */
const STILL_PROBE_MS = 250;
/** The page's fade (its CSS); the view shrinks after it. */
const FADE_MS = 100;
/** The hint stays this long after the pointer leaves a thing, so moving to the next one does not blink it. */
const LINGER_MS = 150;
/** On one thing this long, a cut line shows whole. Chrome's is 1.6 s. */
const EXPAND_MS = 1600;
/** Room around the hint in the view, for its shadow. */
const PAD = 6;
/** From the page's bottom and side to the hint. */
const MARGIN = 6;
/** The pointer this close to the hint's view counts as on it. */
const NEAR_PX = 8;
/** The longest text sent to the page: data: URLs can be megabytes. */
const MAX_TEXT = 2048;
const MAX_TITLE = 60;
/** While no hint shows: one transparent pixel in the window's corner, so that its page stays visible (toast.ts). */
const NO_BOUNDS = { x: 0, y: 0, width: 1, height: 1 };

const ALT_CLICK = process.platform === 'darwin' ? '⌥-click' : 'Alt+click';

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
    opacity: 0;
    transition: opacity ${FADE_MS}ms ease-out;
  }
  #hint.shown { opacity: 1; }
  .line { white-space: pre; overflow: hidden; text-overflow: ellipsis; }
  .info, .warn, .action { font-size: 11px; }
  .info { color: rgba(255, 255, 255, .62); }
  .warn { color: #ffb74d; }
  .action { color: rgba(255, 255, 255, .45); }
  @media (prefers-reduced-motion: reduce) { #hint { transition: none; } }
</style>
<div id="hint" dir="ltr"></div>
<script>
  const hint = document.getElementById('hint');
  /** Put in the lines; returns the hint's size in CSS px, and whether a line was cut. */
  window.setHint = (lines, maxWidth) => {
    hint.replaceChildren(...lines.map((line) => {
      const div = document.createElement('div');
      div.className = 'line ' + line.tone;
      div.textContent = line.text;
      return div;
    }));
    hint.style.maxWidth = maxWidth + 'px';
    const cut = Array.from(hint.children).some((div) => div.scrollWidth > div.clientWidth);
    return { width: hint.offsetWidth, height: hint.offsetHeight, cut };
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
  /** The lines shown, or being put in, as JSON; '' while none. */
  key: string;
  subject?: Subject;
  /** Whole lines are shown (EXPAND_MS). */
  expanded: boolean;
  /** A line did not fit the narrow hint. */
  cut: boolean;
  /** Size of the hint, in DIP. */
  size: { width: number; height: number };
  /** Drops the answers of hints a newer one replaced. */
  seq: number;
  /** What the page last said is at the pointer, and where that was. */
  probe?: { wc: WebContents; result: Probe | undefined; x: number; y: number; at: number };
  poll?: NodeJS.Timeout;
  probing: boolean;
  /** Something changed while the page was being asked: ask again. */
  again: boolean;
  lingerTimer?: NodeJS.Timeout;
  expandTimer?: NodeJS.Timeout;
  slidOut?: NodeJS.Timeout;
  dispose: () => void;
}

const hints = new Map<BrowserWindow, Hint>();
/** The link each page last told about (`update-target-url`); '' for none. */
const targets = new WeakMap<WebContents, string>();
const watched = new WeakSet<WebContents>();
const clicksWatched = new WeakSet<WebContents>();
/** Pages whose ⌥-click went to the hint: their mouse up goes there too. */
const swallowUp = new WeakSet<WebContents>();
let started = false;

function watch(wc: WebContents) {
  if (watched.has(wc)) return;
  watched.add(wc);
  wc.on('update-target-url', (_event, url) => {
    targets.set(wc, url);
    for (const [win, h] of hints) if (h.host.front() === wc) update(win, h, true);
  });
  // A new document has nothing under the pointer until it says so.
  wc.on('did-navigate', () => {
    targets.set(wc, '');
    for (const [win, h] of hints) if (h.host.front() === wc) update(win, h, true);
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
      update(win, h, true);
    }
  });
}

/** Show `win`'s hints while ⌥ is held. */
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
    key: '',
    expanded: false,
    cut: false,
    size: { width: 0, height: 0 },
    seq: 0,
    probing: false,
    again: false,
    dispose: () => {
      win.off('resize', relayout);
      win.off('enter-full-screen', relayout);
      win.off('leave-full-screen', relayout);
      win.off('closed', closed);
    },
  });
}

/** What is in front of `win` changed (a tab switch, the overlay): show what is under the pointer there, or nothing. */
export function refreshLinkHint(win: BrowserWindow) {
  const h = hints.get(win);
  if (h) update(win, h, true);
}

/** The webContents of `win`'s link hint, for the task manager (tasks.ts), once made. */
export function linkHintContents(win: BrowserWindow): WebContents | undefined {
  return hints.get(win)?.hint?.view.webContents;
}

/* ────── Following the pointer ────── */

/** The page in front of `win`, while ⌥ is held in it. */
function activeFront(win: BrowserWindow, h: Hint): WebContents | undefined {
  if (win.isDestroyed() || !altKeyDown() || !win.isFocused()) return undefined;
  const wc = h.host.front();
  return wc && !wc.isDestroyed() ? wc : undefined;
}

/** Follow the pointer while ⌥ is held in `win`, else hide. `changed`: ask the page again now. */
function update(win: BrowserWindow, h: Hint, changed = false) {
  if (!activeFront(win, h)) {
    clearInterval(h.poll);
    h.poll = undefined;
    h.probe = undefined;
    hide(win, h);
    return;
  }
  h.poll ??= setInterval(() => void tick(win, h, false), POLL_MS);
  void tick(win, h, changed);
}

/** Ask the page what is at the pointer, when it moved, or a while passed, or `changed`. */
async function tick(win: BrowserWindow, h: Hint, changed: boolean) {
  const wc = activeFront(win, h);
  if (!wc) return update(win, h);
  if (h.probing) {
    h.again ||= changed;
    return;
  }
  watchClicks(wc);
  const p = pointer(win);
  // The hint moves away from the pointer coming to it, as Chrome's does.
  if (h.shown && h.hint && near(h.hint.view.getBounds(), p)) layout(win, h);
  const last = h.probe;
  const still = last?.wc === wc && last.x === p.x && last.y === p.y && Date.now() - last.at < STILL_PROBE_MS;
  if (still && !changed) return;
  const area = h.host.area();
  let result: Probe | undefined;
  if (p.x >= area.x && p.x < area.x + area.width && p.y >= area.y && p.y < area.y + area.height) {
    const zoom = wc.getZoomFactor();
    h.probing = true;
    try {
      result = await probeAt(wc, (p.x - area.x) / zoom, (p.y - area.y) / zoom);
    } finally {
      h.probing = false;
    }
  }
  if (hints.get(win) !== h || activeFront(win, h) !== wc) return;
  h.probe = { wc, result, x: p.x, y: p.y, at: Date.now() };
  compose(win, h, wc);
  if (h.again) {
    h.again = false;
    void tick(win, h, true);
  }
}

/** Show what the page in front has under the pointer, or start to hide. */
function compose(win: BrowserWindow, h: Hint, wc: WebContents) {
  const probe = h.probe?.wc === wc ? h.probe.result : undefined;
  const subject = describe(win, h, wc, targets.get(wc) ?? '', probe);
  clearTimeout(h.lingerTimer);
  if (!subject) {
    h.subject = undefined;
    // Off a thing: wait for the next one a moment.
    if (h.shown) h.lingerTimer = setTimeout(() => hide(win, h), LINGER_MS);
    else hide(win, h);
    return;
  }
  h.subject = subject;
  show(win, h, subject.lines);
}

/** ⌥-click on the thing the hint is about does what the hint says, instead of reaching the page. */
function watchClicks(wc: WebContents) {
  if (clicksWatched.has(wc)) return;
  clicksWatched.add(wc);
  wc.on('before-mouse-event', (event, mouse) => {
    if (mouse.type === 'mouseUp' && swallowUp.has(wc)) {
      swallowUp.delete(wc);
      event.preventDefault();
      return;
    }
    // Electron 45 gives this event no modifiers: they come from the key events (altKey.ts).
    if (mouse.type !== 'mouseDown' || mouse.button !== 'left' || !onlyAltDown()) return;
    for (const [win, h] of hints) {
      const action = h.subject?.action;
      if (!action || !h.shown || h.host.front() !== wc || !inside(action.rect, pointer(win), 0)) continue;
      event.preventDefault();
      swallowUp.add(wc);
      action.run();
      // A tab opened behind is put under the one in front, which may then cover the hint.
      setImmediate(() => update(win, h, true));
      return;
    }
  });
}

/* ────── What the hint says ────── */

function describe(win: BrowserWindow, h: Hint, wc: WebContents, target: string, probe: Probe | undefined): Subject | undefined {
  const page = wc.getURL();
  const zoom = wc.getZoomFactor();
  const area = h.host.area();
  const toWindow = (r: ProbeRect): Rectangle => ({
    x: Math.floor(area.x + r.x * zoom),
    y: Math.floor(area.y + r.y * zoom),
    width: Math.ceil(r.width * zoom),
    height: Math.ceil(r.height * zoom),
  });
  if (target) return describeLink(win, h, target, page, probe, toWindow);
  if (probe?.form) return describeForm(probe.form, page);
  if (probe?.image) return describeImage(h, probe.image, toWindow);
  if (probe?.heading) return describeHeading(h, probe.heading, toWindow);
  return undefined;
}

function describeLink(
  win: BrowserWindow,
  h: Hint,
  url: string,
  page: string,
  probe: Probe | undefined,
  toWindow: (r: ProbeRect) => Rectangle,
): Subject {
  const link = probe?.link?.href === url ? probe.link : undefined;
  // Where ⌥-click counts: the link, or the iframe it was told from.
  const rect = link ? toWindow(link.rect) : probe?.frame ? toWindow(probe.frame) : undefined;
  const parsed = parse(url);
  const samePage = stripHash(url) === stripHash(page);
  const lines: Line[] = [{ text: samePage && parsed?.hash ? fragmentText(parsed.hash) : linkText(url, parsed), tone: 'main' }];
  const info: string[] = [];
  let action: Subject['action'];
  let actionText = '';

  if (link?.sponsored) info.push('Sponsored');
  if (link && link.download !== null && link.downloadHonoured) {
    info.push(link.download ? `Downloads as “${clip(link.download, MAX_TITLE)}”` : 'Downloads');
  }
  if (otherSite(parsed, parse(page))) info.push('Other site');
  if (samePage) {
    info.push(parsed?.hash ? 'On this page' : 'This page');
    if (parsed?.hash && rect) {
      action = { run: () => h.host.copy(url, 'Link copied'), rect };
      actionText = `${ALT_CLICK} copies the link`;
    }
  } else {
    const open = findOpenTab(url, win);
    if (open) {
      const title = `“${clip(open.title || open.url, MAX_TITLE)}”`;
      info.push(open.win === win ? `Open in tab ${title}` : `Open in another window: ${title}`);
      if (rect) {
        action = { run: () => open.host.showTab(open.id), rect };
        actionText = `${ALT_CLICK} goes to that tab`;
      }
    } else {
      const visit = h.host.lastVisit(url) ?? (parsed?.hash ? h.host.lastVisit(stripHash(url)) : undefined);
      if (visit) info.push(`Visited ${ago(visit.time)}`);
    }
  }
  if (info.length > 0) lines.push({ text: info.join(' · '), tone: 'info' });

  // An image inside the link
  const image = link && probe?.image;
  if (image) {
    lines.push({ text: ['Image', ...imageFacts(image), ...(image.alt ? [`“${image.alt}”`] : [])].join(' · '), tone: 'info' });
    if (!action && opensInTab(image.src)) {
      action = { run: () => h.host.openInBackground(image.src), rect: toWindow(image.rect) };
      actionText = `${ALT_CLICK} opens the image in a new tab`;
    }
  }
  if (actionText) lines.push({ text: actionText, tone: 'action' });
  return { lines, action };
}

function describeForm(form: ProbedForm, page: string): Subject {
  const action = parse(form.action);
  const other = otherSite(action, parse(page));
  const lines: Line[] = [
    { text: `Sends to ${displayUrl(form.action)}`, tone: 'main' },
    { text: [`Form, ${form.method}`, ...(other ? ['Other site'] : [])].join(' · '), tone: 'info' },
  ];
  if (form.password && action?.protocol === 'http:') {
    lines.push({ text: 'Your password would go unencrypted', tone: 'warn' });
  } else if (form.password && other) {
    lines.push({ text: `Your password would go to another site: ${action!.host}`, tone: 'warn' });
  }
  return { lines };
}

function describeImage(h: Hint, image: ProbedImage, toWindow: (r: ProbeRect) => Rectangle): Subject {
  const lines: Line[] = [{ text: displayUrl(image.src), tone: 'main' }];
  const facts = imageFacts(image);
  if (facts.length > 0) lines.push({ text: facts.join(' · '), tone: 'info' });
  if (image.alt) lines.push({ text: `“${image.alt}”`, tone: 'info' });
  if (!opensInTab(image.src)) return { lines };
  lines.push({ text: `${ALT_CLICK} opens it in a new tab`, tone: 'action' });
  return { lines, action: { run: () => h.host.openInBackground(image.src), rect: toWindow(image.rect) } };
}

function describeHeading(h: Hint, heading: ProbedHeading, toWindow: (r: ProbeRect) => Rectangle): Subject {
  return {
    lines: [
      // The rest of the address is the page's own.
      { text: fragmentText(parse(heading.url)?.hash ?? heading.url), tone: 'main' },
      { text: `${ALT_CLICK} copies the link to this section`, tone: 'action' },
    ],
    action: { run: () => h.host.copy(heading.url, 'Link to heading copied'), rect: toWindow(heading.rect) },
  };
}

/** A tab showing `url` (whatever its fragment), in `win` first, then in the other windows. */
function findOpenTab(url: string, win: BrowserWindow) {
  const wanted = stripHash(url);
  const windows = [...hints].sort(([a]) => (a === win ? -1 : 1));
  for (const [w, h] of windows) {
    if (w.isDestroyed()) continue;
    const tab = h.host.tabs().find((t) => stripHash(t.url) === wanted);
    if (tab) return { ...tab, win: w, host: h.host };
  }
  return undefined;
}

/**
 * An address as the hint shows it: without user name and password, which would make
 * `https://bank.com@evil.example/` read as bank.com, and without the slash of a bare host, as
 * Chrome's. Percent-escapes read as text, unless that brings in characters that could hide or
 * reorder what the address says. The host stays as the URL parser gives it (punycode).
 */
export function displayUrl(raw: string): string {
  // A local file as its path, ~ for the home folder, as the title bar shows it.
  if (raw.startsWith('file:')) return addressText(raw, app.getPath('home')).slice(0, MAX_TEXT);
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
  return decodeSafely(text, decodeURI).slice(0, MAX_TEXT);
}

/** Control and invisible characters, bidi marks and overrides, blanks that look like nothing. */
const UNSAFE = /[\u0000-\u001f\u007f-\u00a0\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/;

function decodeSafely(text: string, decode: (s: string) => string): string {
  try {
    const decoded = decode(text);
    return UNSAFE.test(decoded) ? text : decoded;
  } catch {
    // A malformed escape: shown as it is
    return text;
  }
}

/** `#fragment` of a place on the page, decoded as displayUrl decodes. */
function fragmentText(hash: string): string {
  return decodeSafely(hash, decodeURIComponent).slice(0, MAX_TEXT);
}

/** mailto: and tel: as words, any other address as displayUrl does. */
function linkText(url: string, parsed: URL | undefined): string {
  if (parsed?.protocol === 'mailto:') {
    const to = decodeSafely(parsed.pathname, decodeURIComponent);
    const subject = parsed.searchParams.get('subject');
    return `Email ${to}${subject && !UNSAFE.test(subject) ? ` · “${clip(subject, MAX_TITLE)}”` : ''}`;
  }
  if (parsed?.protocol === 'tel:') return `Call ${decodeSafely(parsed.pathname, decodeURIComponent)}`;
  return displayUrl(url);
}

function imageFacts(image: ProbedImage): string[] {
  const facts: string[] = [];
  if (image.width > 0 && image.height > 0) facts.push(`${image.width} × ${image.height}`);
  const format = imageFormat(image.src);
  if (format) facts.push(format);
  if (image.bytes > 0) facts.push(formatBytes(image.bytes));
  return facts;
}

const FORMATS: Record<string, string> = {
  jpg: 'JPEG', jpeg: 'JPEG', png: 'PNG', gif: 'GIF', webp: 'WebP', avif: 'AVIF', svg: 'SVG', 'svg+xml': 'SVG',
  bmp: 'BMP', ico: 'ICO', 'x-icon': 'ICO', tif: 'TIFF', tiff: 'TIFF', heic: 'HEIC', jxl: 'JPEG XL',
};

/** The format the address names: a data: URL's type, the file's extension or a CDN's format parameter. */
function imageFormat(src: string): string | undefined {
  const data = /^data:image\/([\w+.-]+)/i.exec(src);
  if (data) return FORMATS[data[1].toLowerCase()];
  const url = parse(src);
  if (!url) return undefined;
  const ext = /\.(\w+)$/.exec(url.pathname)?.[1].toLowerCase();
  if (ext && FORMATS[ext]) return FORMATS[ext];
  const param = (url.searchParams.get('fm') ?? url.searchParams.get('format') ?? '').toLowerCase();
  return FORMATS[param];
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

/** "yesterday", "3 days ago": how long ago `time` was. */
function ago(time: number): string {
  const s = Math.round((time - Date.now()) / 1000);
  const abs = Math.abs(s);
  if (abs < 60) return 'just now';
  if (abs < 3600) return relative.format(Math.round(s / 60), 'minute');
  if (abs < 86400) return relative.format(Math.round(s / 3600), 'hour');
  if (abs < 86400 * 30) return relative.format(Math.round(s / 86400), 'day');
  if (abs < 86400 * 365) return relative.format(Math.round(s / (86400 * 30)), 'month');
  return relative.format(Math.round(s / (86400 * 365)), 'year');
}

/** Second-level labels under which a country's sites are registered (co.uk, com.au, ne.jp…). */
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'ne', 'or', 'go', 'gv', 'mil']);

/**
 * A guess at the registrable domain, without Chromium's public suffix list, which Electron does
 * not expose: the last two labels, three under a country's second level (example.co.uk). Also what
 * browser://site-settings counts a site's cookies for (siteData.ts).
 */
export function siteOf(host: string): string {
  host = host.replace(/^www\./, '');
  if (/^[\d.]+$/.test(host) || host.includes(':')) return host;
  const labels = host.split('.');
  const n = labels.length >= 3 && labels[labels.length - 1].length === 2 && SECOND_LEVEL.has(labels[labels.length - 2]) ? 3 : 2;
  return labels.slice(-n).join('.');
}

function otherSite(a: URL | undefined, b: URL | undefined): boolean {
  return isWeb(a) && isWeb(b) && siteOf(a.hostname) !== siteOf(b.hostname);
}

function isWeb(url: URL | undefined): url is URL {
  return url?.protocol === 'http:' || url?.protocol === 'https:';
}

/** openTabInBackground takes these; a data: URL it would read as a host. */
function opensInTab(src: string): boolean {
  return /^(https?|file|blob):/i.test(src);
}

function parse(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

const stripHash = (url: string) => url.replace(/#.*$/, '');
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/* ────── The view ────── */

function show(win: BrowserWindow, h: Hint, lines: Line[]) {
  const key = JSON.stringify(lines);
  if (key === h.key) {
    // A tab view added since may lie over it.
    if (h.shown && h.hint) raise(win, h.hint.view);
    return;
  }
  h.key = key;
  h.expanded = false;
  clearTimeout(h.expandTimer);
  h.expandTimer = setTimeout(() => {
    if (h.key !== key || !h.cut) return;
    h.expanded = true;
    void render(win, h, lines, key);
  }, EXPAND_MS);
  void render(win, h, lines, key);
}

/** Put `lines` into the hint's page, size and place its view, and fade it in. */
async function render(win: BrowserWindow, h: Hint, lines: Line[], key: string) {
  h.hint ??= create(win, h);
  const seq = ++h.seq;
  const current = () => seq === h.seq && hints.get(win) === h && !win.isDestroyed() && h.key === key;
  if (!(await h.hint.ready) || !current()) return;
  const wc = h.hint.view.webContents;
  const area = h.host.area();
  const zoom = wc.getZoomFactor();
  const narrow = Math.max(80, Math.min(Math.max(area.width / 3, 320), area.width / 2 - 2 * MARGIN));
  let maxWidth = h.expanded && !pointerInBand(win, h) ? area.width - 2 * MARGIN : narrow;
  maxWidth = Math.max(40, Math.floor(maxWidth / zoom));
  const size = await wc
    .executeJavaScript(`setHint(${JSON.stringify(lines)}, ${maxWidth})`)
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

function inside(rect: Rectangle, p: { x: number; y: number }, margin: number) {
  return p.x >= rect.x - margin && p.x < rect.x + rect.width + margin
    && p.y >= rect.y - margin && p.y < rect.y + rect.height + margin;
}

const near = (rect: Rectangle, p: { x: number; y: number }) => inside(rect, p, NEAR_PX);

/** The pointer is level with the hint, where whole lines would cover it. */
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
  h.key = '';
  h.subject = undefined;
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
  clearInterval(h.poll);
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
