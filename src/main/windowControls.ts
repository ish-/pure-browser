import { BrowserWindow } from 'electron';

/**
 * Optional window controls (setting `showWindowControls`, macOS only).
 *
 * The window stays frameless: `frame` cannot change on a live window, but
 * traffic lights can be shown on a frameless one with setWindowButtonVisibility.
 * While they are shown, TabManager lays every child view out below a strip of
 * TITLE_BAR_HEIGHT. The strip is the window's own webContents, which sits under
 * all child views; it loads STRIP_URL, whose `app-region: drag` makes the strip
 * the handle for moving the window. Nothing overlaps the strip, so the drag
 * region cannot swallow clicks meant for a tab.
 *
 * The strip shows the active tab's URL (host emphasised) and a braille spinner
 * while the tab loads. TabManager reports both through setTitleBarInfo; the
 * page animates the spinner itself.
 */

/** Height of a standard macOS title bar; the traffic lights are centred in it. */
const TITLE_BAR_HEIGHT = 28;

/** Spinner frames, one every SPINNER_MS while the active tab loads. */
const SPINNER_FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
const SPINNER_MS = 80;

// Text goes in with textContent only: the URL is page-controlled.
const STRIP_URL = 'data:text/html;charset=utf-8,' + encodeURIComponent(`<!DOCTYPE html>
<meta charset="utf-8">
<style>
  html, body { margin: 0; height: 100%; background: transparent; }
  #bar {
    height: ${TITLE_BAR_HEIGHT}px; box-sizing: border-box;
    /* Clear of the traffic lights, and symmetric so the URL stays centred. */
    padding: 0 80px;
    display: flex; align-items: center; justify-content: center;
    app-region: drag; user-select: none; cursor: default;
    font: 12px -apple-system, system-ui, sans-serif; color: #8a8a8a;
    background: #e8e8e8; box-shadow: inset 0 -1px #d1d1d1;
  }
  #title { position: relative; min-width: 0; }
  #url { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  #url b { font-weight: normal; color: #262626; }
  #url span { unicode-bidi: isolate; }
  /* Hangs left of the URL, so starting and stopping does not move it. */
  #spin { position: absolute; right: 100%; margin-right: 6px; }
  @media (prefers-color-scheme: dark) {
    #bar { color: #8c8c8c; background: #2a2a2a; box-shadow: inset 0 -1px #000; }
    #url b { color: #e6e6e6; }
  }
</style>
<div id="bar"><div id="title"><span id="spin"></span><span id="url"></span></div></div>
<script>
  const FRAMES = '${SPINNER_FRAMES}';
  const spin = document.getElementById('spin');
  const urlEl = document.getElementById('url');
  let timer = 0;
  let frame = 0;

  function showUrl(url) {
    let host = '';
    try { host = new URL(url).host; } catch {}
    const at = host ? url.indexOf(host) : -1;
    if (at < 0) { urlEl.textContent = url; return; }
    let rest = url.slice(at + host.length);
    try { rest = decodeURI(rest); } catch {}
    const hostEl = document.createElement('b');
    hostEl.textContent = host;
    const restEl = document.createElement('span');
    restEl.textContent = rest;
    urlEl.replaceChildren(url.slice(0, at), hostEl, restEl);
  }

  window.update = ({ url, loading }) => {
    showUrl(url);
    if (loading && !timer) {
      spin.textContent = FRAMES[frame = 0];
      timer = setInterval(() => { spin.textContent = FRAMES[++frame % FRAMES.length]; }, ${SPINNER_MS});
    } else if (!loading && timer) {
      clearInterval(timer);
      timer = 0;
      spin.textContent = '';
    }
  };
</script>`);

export interface TitleBarInfo {
  url: string;
  loading: boolean;
}

const shown = new WeakSet<BrowserWindow>();
/** Windows whose strip page has loaded and defines update(). */
const ready = new WeakSet<BrowserWindow>();
/** Latest info per window, kept while the strip is hidden so that showing it starts current. */
const titleBarInfo = new WeakMap<BrowserWindow, TitleBarInfo>();

export const windowControlsSupported = process.platform === 'darwin';

/** Show or hide the traffic lights and the drag strip. The caller re-lays out the views. */
export function setWindowControls(win: BrowserWindow, show: boolean) {
  if (!windowControlsSupported || win.isDestroyed() || shown.has(win) === show) return;
  if (show) shown.add(win);
  else shown.delete(win);
  ready.delete(win);
  win.setWindowButtonVisibility(show);
  win.webContents
    .loadURL(show ? STRIP_URL : 'about:blank')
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

/** What the strip shows for this window; cheap to call on every navigation and load event. */
export function setTitleBarInfo(win: BrowserWindow, info: TitleBarInfo) {
  const prev = titleBarInfo.get(win);
  if (prev && prev.url === info.url && prev.loading === info.loading) return;
  titleBarInfo.set(win, info);
  pushTitleBarInfo(win);
}

function pushTitleBarInfo(win: BrowserWindow) {
  const info = titleBarInfo.get(win);
  if (!info || !ready.has(win) || win.isDestroyed()) return;
  win.webContents.executeJavaScript(`update(${JSON.stringify(info)})`).catch(() => {});
}
