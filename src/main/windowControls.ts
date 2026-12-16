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
 * Right of the traffic lights are back, forward and reload buttons; reload turns
 * into stop while the tab loads, and Shift+click reloads ignoring the cache.
 * Clicks go out through preload-titlebar ('titlebar:action', handled in main.ts
 * by TabManager.titleBarAction). In the middle is the active tab's URL (host
 * emphasised), with a braille spinner while the tab loads. TabManager reports
 * the state through setTitleBarInfo; the page animates the spinner itself.
 */

export type TitleBarAction = 'back' | 'forward' | 'reload' | 'hard-reload' | 'stop';

export interface TitleBarInfo {
  url: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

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
    position: relative;
    height: ${TITLE_BAR_HEIGHT}px; box-sizing: border-box;
    /* Clear of the traffic lights and the buttons, and symmetric so the URL stays centred. */
    padding: 0 170px;
    display: flex; align-items: center; justify-content: center;
    app-region: drag; user-select: none; cursor: default;
    font: 12px -apple-system, system-ui, sans-serif; color: #8a8a8a;
    background: #e8e8e8; box-shadow: inset 0 -1px #d1d1d1;
  }
  /* Right of the traffic lights, which end at about 70px. */
  #nav { position: absolute; left: 80px; top: 0; height: 100%; display: flex; align-items: center; gap: 2px; }
  #nav button {
    app-region: no-drag;
    width: 26px; height: 20px; padding: 0; border: 0; border-radius: 5px;
    background: transparent; color: inherit; cursor: default;
    font: 14px/1 -apple-system, system-ui, sans-serif;
  }
  #nav button:hover:not(:disabled) { background: rgba(0, 0, 0, .08); color: #262626; }
  #nav button:disabled { opacity: .35; }
  #title { position: relative; min-width: 0; }
  #url { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  #url b { font-weight: normal; color: #262626; }
  #url span { unicode-bidi: isolate; }
  /* Hangs left of the URL, so starting and stopping does not move it. */
  #spin { position: absolute; right: 100%; margin-right: 6px; }
  @media (prefers-color-scheme: dark) {
    #bar { color: #8c8c8c; background: #2a2a2a; box-shadow: inset 0 -1px #000; }
    #nav button:hover:not(:disabled) { background: rgba(255, 255, 255, .1); color: #e6e6e6; }
    #url b { color: #e6e6e6; }
  }
</style>
<div id="bar">
  <div id="nav">
    <button id="back" tabindex="-1" title="Back" disabled>←</button>
    <button id="forward" tabindex="-1" title="Forward" disabled>→</button>
    <button id="reload" tabindex="-1" title="Reload" disabled>↻</button>
  </div>
  <div id="title"><span id="spin"></span><span id="url"></span></div>
</div>
<script>
  const FRAMES = '${SPINNER_FRAMES}';
  const $ = (id) => document.getElementById(id);
  const spin = $('spin');
  const urlEl = $('url');
  let timer = 0;
  let frame = 0;
  let loading = false;

  const send = (action) => window.titleBar?.action(action);
  $('back').onclick = () => send('back');
  $('forward').onclick = () => send('forward');
  $('reload').onclick = (e) => send(loading ? 'stop' : e.shiftKey ? 'hard-reload' : 'reload');
  // Keep the click from focusing the button; main gives focus back to the tab.
  for (const button of document.querySelectorAll('button')) button.onmousedown = (e) => e.preventDefault();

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

  window.update = (info) => {
    showUrl(info.url);
    loading = info.loading;
    $('back').disabled = !info.canGoBack;
    $('forward').disabled = !info.canGoForward;
    const reload = $('reload');
    reload.disabled = !info.url;
    reload.textContent = loading ? '✕' : '↻';
    reload.title = loading ? 'Stop' : 'Reload (Shift: ignore cache)';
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

const shown = new WeakSet<BrowserWindow>();
/** Windows whose strip page has loaded and defines update(). */
const ready = new WeakSet<BrowserWindow>();
/** Latest info per window as JSON, kept while the strip is hidden so that showing it starts current. */
const titleBarInfo = new WeakMap<BrowserWindow, string>();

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
  const json = JSON.stringify(info);
  if (titleBarInfo.get(win) === json) return;
  titleBarInfo.set(win, json);
  pushTitleBarInfo(win);
}

function pushTitleBarInfo(win: BrowserWindow) {
  const json = titleBarInfo.get(win);
  if (!json || !ready.has(win) || win.isDestroyed()) return;
  win.webContents.executeJavaScript(`update(${json})`).catch(() => {});
}
