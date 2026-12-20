import { contextBridge, ipcRenderer } from 'electron';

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
 * 3. `chrome.runtime.onInstalled`.
 *    Electron never fires the native event (src/main/extensionInstallEvents.ts
 *    fires it instead). On the library's copy of `runtime` it becomes an event
 *    of the library's kind: the first listener subscribes through its router
 *    (`crx-add-listener`), and the main process sends `crx-runtime.onInstalled`.
 *    The native event gets no listeners, so a future Electron that fires it
 *    cannot deliver it twice. Like 2, a no-op on the native `runtime`.
 *
 * 4. `chrome.omnibox`, which neither Electron nor the library has, for an
 *    extension whose manifest names `omnibox.keyword` (only those get it in
 *    Chrome, and Raindrop.io checks for it). Its events are of the router's
 *    kind as in 3, its calls go to the router's handlers in
 *    src/main/extensionOmnibox.ts (`crx-msg`). onInputChanged's `suggest`
 *    callback answers the request id main sent along with the text.
 *    The library freezes `chrome` at the end of its preload, but the global
 *    binding stays writable: `chrome` becomes a frozen copy with `omnibox`
 *    added. The copy holds the same API objects, `runtime` of 2 and 3 too.
 *
 * Runs through executeInMainWorld, so the function must stay self-contained.
 */
type Subscribe = (extensionId: string, eventName: string, dispatch: (...args: unknown[]) => void) => void;
type Call = (extensionId: string, handlerName: string, ...args: unknown[]) => Promise<unknown>;

function patchExtensionGlobals(subscribe: Subscribe, call: Call) {
  type Listener = (...args: unknown[]) => void;
  type Runtime = { id?: string; lastError?: unknown; getManifest?: () => { omnibox?: { keyword?: unknown } } };
  const g = globalThis as { chrome?: { runtime?: Runtime }; browser?: { runtime?: Runtime } };

  const nativeRuntime = g.browser?.runtime;
  const runtime = g.chrome?.runtime;
  const isLibraryCopy = Boolean(nativeRuntime && runtime && runtime !== nativeRuntime);

  if (isLibraryCopy && !('lastError' in runtime!)) {
    Object.defineProperty(runtime, 'lastError', {
      get: () => nativeRuntime!.lastError,
      configurable: true,
      enumerable: true,
    });
  }

  const extensionId = runtime?.id;

  /** An event of the library's router's kind; `adapt` turns what main sends into the listeners' arguments. */
  const routerEvent = (id: string, eventName: string, adapt: (args: unknown[]) => unknown[] = (args) => args) => {
    const listeners = new Set<Listener>();
    let subscribed = false;
    const dispatch = (...args: unknown[]) => {
      const listenerArgs = adapt(args);
      for (const listener of [...listeners]) {
        try {
          listener(...listenerArgs);
        } catch (err) {
          console.error(err);
        }
      }
    };
    return {
      addListener(listener: Listener) {
        if (typeof listener !== 'function') throw new TypeError(`${eventName}.addListener: not a function`);
        listeners.add(listener);
        if (!subscribed) {
          subscribed = true;
          subscribe(id, eventName, dispatch);
        }
      },
      removeListener: (listener: Listener) => void listeners.delete(listener),
      hasListener: (listener: Listener) => listeners.has(listener),
      hasListeners: () => listeners.size > 0,
    };
  };

  if (isLibraryCopy && extensionId) {
    const onInstalled = routerEvent(extensionId, 'runtime.onInstalled');
    Object.defineProperty(runtime, 'onInstalled', { value: onInstalled, configurable: true, enumerable: true, writable: true });
  }

  const omniboxKeyword = (nativeRuntime ?? runtime)?.getManifest?.()?.omnibox?.keyword;
  const chrome = g.chrome as Record<string, unknown> | undefined;
  if (isLibraryCopy && extensionId && chrome && !chrome.omnibox && typeof omniboxKeyword === 'string') {
    const id = extensionId;
    const omnibox = {
      onInputStarted: routerEvent(id, 'omnibox.onInputStarted'),
      onInputChanged: routerEvent(id, 'omnibox.onInputChanged', ([text, requestId]) => [
        text,
        (results: unknown) => void call(id, 'omnibox.suggest', requestId, results).catch((err) => console.error(err)),
      ]),
      onInputEntered: routerEvent(id, 'omnibox.onInputEntered'),
      onInputCancelled: routerEvent(id, 'omnibox.onInputCancelled'),
      onDeleteSuggestion: routerEvent(id, 'omnibox.onDeleteSuggestion'),
      setDefaultSuggestion(suggestion: unknown, callback?: () => void): Promise<void> {
        const done = call(id, 'omnibox.setDefaultSuggestion', suggestion).then(() => undefined);
        if (typeof callback === 'function') done.then(callback, callback);
        return done;
      },
      OnInputEnteredDisposition: { CURRENT_TAB: 'currentTab', NEW_FOREGROUND_TAB: 'newForegroundTab', NEW_BACKGROUND_TAB: 'newBackgroundTab' },
      DescriptionStyleType: { URL: 'url', MATCH: 'match', DIM: 'dim' },
    };
    try {
      if (Object.isExtensible(chrome)) {
        Object.defineProperty(chrome, 'omnibox', { value: omnibox, configurable: true, enumerable: true });
      } else {
        const copy = Object.create(Object.getPrototypeOf(chrome), Object.getOwnPropertyDescriptors(chrome));
        Object.defineProperty(copy, 'omnibox', { value: omnibox, configurable: true, enumerable: true });
        Object.defineProperty(globalThis, 'chrome', { value: Object.freeze(copy), configurable: true, enumerable: true, writable: true });
      }
    } catch (err) {
      console.error('chrome.omnibox could not be set up:', err);
    }
  }

  Object.defineProperty(globalThis, 'browser', {
    get: () => g.chrome,
    configurable: true,
    enumerable: true,
  });
}

/** What the library's ExtensionEvent does in its preload (src/renderer/event.ts), for one event. */
const subscribe: Subscribe = (extensionId, eventName, dispatch) => {
  ipcRenderer.send('crx-add-listener', extensionId, eventName);
  ipcRenderer.on(`crx-${eventName}`, (_event, ...args) => dispatch(...args));
};

/** A call of the library's chrome.* APIs (its preload's invokeExtension), to a handler of its router. */
const call: Call = (extensionId, handlerName, ...args) => ipcRenderer.invoke('crx-msg', extensionId, handlerName, ...args);

if (process.type === 'service-worker' || location.href.startsWith('chrome-extension://')) {
  contextBridge.executeInMainWorld({ func: patchExtensionGlobals, args: [subscribe, call] });

  // Task manager (src/main/tasks.ts): a service worker's process has no webContents, so only the
  // worker can name its pid. Its footprint stays unknown: getProcessMemoryInfo resolves empty there.
  // Same handler in preload-ui and preload-tab: preloads cannot share a chunk.
  ipcRenderer.on('tasks:measure', async (_event, id: number) => {
    const memory = await process.getProcessMemoryInfo().catch(() => undefined);
    const heap = process.getHeapStatistics();
    ipcRenderer.send('tasks:measured', id, { pid: process.pid, footprintKb: memory?.private, jsAllocatedKb: heap.totalHeapSize, jsUsedKb: heap.usedHeapSize });
  });
}
