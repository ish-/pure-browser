/**
 * The title bar strip of an extension popup window (extensionPopup.ts), as a data: URL: the
 * extension's icon and name, centred, in the colours of the browser windows' strip
 * (titleBarPage.ts, setting `titleBarColor`). On macOS the traffic lights sit on its left;
 * elsewhere it draws a close button on the right, which closes the window with window.close()
 * (the strip is the window's own webContents, with one history entry, so Chromium lets it).
 *
 * Main pushes { name, icon, color } with update(): icon is a crx://extension-icon URL, color
 * #rrggbb or null for the system greys. The strip runs without a preload; the name goes in with
 * textContent only.
 */

import { STRIP_COLOR_CSS, STRIP_COLOR_SCRIPT, TITLE_BAR_HEIGHT, svg } from './titleBarPage';

const IS_MAC = process.platform === 'darwin';

/**
 * Room for the window buttons: on macOS the traffic lights on the left, which end at about 70px;
 * elsewhere the close button on the right. A spacer as wide on the other side keeps the name
 * centred in the window, and gives way first when the popup is too narrow, as in a native title bar.
 */
const BUTTONS = IS_MAC ? 76 : 32;
const EDGE = 8;

// No backticks in the page script below: it lives inside this template literal.
const HTML = `<!DOCTYPE html>
<meta charset="utf-8">
<style>
  html, body { margin: 0; height: 100%; background: transparent; overflow: hidden; }
  ${STRIP_COLOR_CSS}
  #bar {
    position: relative;
    height: ${TITLE_BAR_HEIGHT}px; box-sizing: border-box;
    padding: ${IS_MAC ? `0 ${EDGE}px 0 ${BUTTONS}px` : `0 ${BUTTONS}px 0 ${EDGE}px`};
    display: flex; align-items: center; justify-content: center;
    app-region: drag; user-select: none; cursor: default;
    font: 12px -apple-system, system-ui, sans-serif; color: var(--fg);
    background: var(--bg); box-shadow: inset 0 -1px var(--edge);
    transition: background-color .2s;
  }
  #bar::${IS_MAC ? 'after' : 'before'} { content: ''; flex: 0 1000 ${BUTTONS - EDGE}px; }
  #icon { flex: none; width: 16px; height: 16px; margin-right: 6px; }
  #icon:not([src]) { display: none; }
  #name { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  #close {
    app-region: no-drag; position: absolute; right: 4px; top: 4px;
    display: flex; align-items: center; justify-content: center;
    width: 26px; height: 20px; padding: 0; border: 0; border-radius: 5px;
    background: transparent; color: var(--muted); cursor: default;
  }
  #close:hover { background: #e5484d; color: #fff; }
  .icon { width: 14px; height: 14px; }
</style>
<div id="bar">
  <img id="icon" alt="">
  <span id="name"></span>
  ${IS_MAC ? '' : `<button id="close" tabindex="-1" title="Close (Ctrl+W)">${svg('close')}</button>`}
</div>
<script>
  ${STRIP_COLOR_SCRIPT}
  const $ = (id) => document.getElementById(id);
  if ($('close')) {
    $('close').onmousedown = (e) => e.preventDefault();
    $('close').onclick = () => window.close();
  }
  window.update = (info) => {
    applyColor(info.color);
    $('name').textContent = info.name || '';
    // The window's title (Window menu, Mission Control) follows this page's.
    document.title = info.name || '';
    if (info.icon && $('icon').getAttribute('src') !== info.icon) $('icon').src = info.icon;
  };
</script>`;

export const POPUP_TITLE_BAR_PAGE_URL = 'data:text/html;charset=utf-8,' + encodeURIComponent(HTML);
