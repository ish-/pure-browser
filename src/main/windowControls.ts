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
 */

/** Height of a standard macOS title bar; the traffic lights are centred in it. */
const TITLE_BAR_HEIGHT = 28;

const STRIP_URL = 'data:text/html,' + encodeURIComponent(`<!DOCTYPE html>
<style>
  html, body { margin: 0; height: 100%; background: transparent; }
  div { height: ${TITLE_BAR_HEIGHT}px; app-region: drag; background: #e8e8e8; box-shadow: inset 0 -1px #d1d1d1; }
  @media (prefers-color-scheme: dark) { div { background: #2a2a2a; box-shadow: inset 0 -1px #000; } }
</style>
<div></div>`);

const shown = new WeakSet<BrowserWindow>();

export const windowControlsSupported = process.platform === 'darwin';

/** Show or hide the traffic lights and the drag strip. The caller re-lays out the views. */
export function setWindowControls(win: BrowserWindow, show: boolean) {
  if (!windowControlsSupported || win.isDestroyed() || shown.has(win) === show) return;
  if (show) shown.add(win);
  else shown.delete(win);
  win.setWindowButtonVisibility(show);
  // A quick off/on supersedes the previous load, which then rejects with ERR_ABORTED.
  win.webContents.loadURL(show ? STRIP_URL : 'about:blank').catch(() => {});
}

/** Space above the child views. In full screen macOS shows its own title bar on hover. */
export function titleBarInset(win: BrowserWindow): number {
  return shown.has(win) && !win.isFullScreen() ? TITLE_BAR_HEIGHT : 0;
}
