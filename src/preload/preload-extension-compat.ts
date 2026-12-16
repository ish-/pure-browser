import { contextBridge } from 'electron';

/**
 * Session preload for extension contexts (background service workers and
 * chrome-extension:// pages), registered in src/main/extensions.ts.
 *
 * Chromium exposes a native `browser` namespace next to `chrome`.
 * electron-chrome-extensions only patches `chrome`, so extensions that prefer
 * `self.browser || self.chrome` (uBlock Origin Lite does) get the native,
 * incomplete object: no commands/contextMenus/windows/webNavigation, and a
 * tabs.* that bypasses our tab model. Their service worker then dies on
 * `browser.commands.onCommand`. Point `browser` at the patched `chrome`.
 *
 * A getter, so it does not matter whether this runs before or after the
 * library's own preload.
 */
function aliasBrowserToChrome() {
  Object.defineProperty(globalThis, 'browser', {
    get: () => (globalThis as { chrome?: unknown }).chrome,
    configurable: true,
    enumerable: true,
  });
}

if (process.type === 'service-worker' || location.href.startsWith('chrome-extension://')) {
  contextBridge.executeInMainWorld({ func: aliasBrowserToChrome });
}
