import { contextBridge } from 'electron';

/**
 * Session preload for extension contexts (background service workers and
 * chrome-extension:// pages), registered in src/main/extensions.ts after the
 * library's own preload, so it runs after the library has patched `chrome`.
 *
 * 1. `browser` → patched `chrome`.
 *    Chromium exposes a native `browser` namespace next to `chrome`.
 *    electron-chrome-extensions only patches `chrome`, so extensions that prefer
 *    `self.browser || self.chrome` (uBlock Origin Lite does) get the native,
 *    incomplete object: no commands/contextMenus/windows/webNavigation, and a
 *    tabs.* that bypasses our tab model. Their service worker then dies on
 *    `browser.commands.onCommand`. Point `browser` at the patched `chrome`.
 *    A getter, so this part does not depend on the preload order.
 *
 * 2. `chrome.runtime.lastError`.
 *    The library replaces `chrome.runtime` with a plain `{ ...nativeRuntime }`
 *    copy, but Chromium sets `lastError` on the native object while a callback
 *    runs. Through the copy it always reads `undefined`, so no extension can
 *    check it, and every failed callback call (`runtime.sendMessage`,
 *    `tabs.sendMessage`, …) is logged as "Unchecked runtime.lastError".
 *    The native `browser.runtime` is that same native object (checked in a
 *    content script world: `browser.runtime === chrome.runtime`), so forward
 *    `lastError` to it before `browser` is re-pointed. If this preload ever ran
 *    before the library's, `chrome.runtime` would still be native and this is a
 *    no-op.
 *
 * Runs through executeInMainWorld, so the function must stay self-contained.
 */
function patchExtensionGlobals() {
  type Runtime = { lastError?: unknown };
  const g = globalThis as { chrome?: { runtime?: Runtime }; browser?: { runtime?: Runtime } };

  const nativeRuntime = g.browser?.runtime;
  const runtime = g.chrome?.runtime;
  if (nativeRuntime && runtime && runtime !== nativeRuntime && !('lastError' in runtime)) {
    Object.defineProperty(runtime, 'lastError', {
      get: () => nativeRuntime.lastError,
      configurable: true,
      enumerable: true,
    });
  }

  Object.defineProperty(globalThis, 'browser', {
    get: () => g.chrome,
    configurable: true,
    enumerable: true,
  });
}

if (process.type === 'service-worker' || location.href.startsWith('chrome-extension://')) {
  contextBridge.executeInMainWorld({ func: patchExtensionGlobals });
}
