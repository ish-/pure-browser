# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

pure-browser is a keyboard-first browser with no tab bar or address bar, built on Electron 45, SolidJS and Tailwind 3. All browser UI (omnibar, tab switcher, history, extensions) lives in transparent overlays that appear on a hotkey and disappear after the action. The design rationale is in `docs/1-concept.md` … `docs/4-advanced-features.md`. Chrome extension support, its wiring, verified behaviour and known gaps are in `docs/EXTENSIONS.md`.

## Commands

There is no test runner and no linter.

- `npm run dev`: builds main and preload once, starts the Vite dev server for the renderer (`http://localhost:5173`, with HMR), then launches Electron after `sleep 2`.
- `npm run build`: main → `dist/main/pure-browser.js`, preload → `dist/preload/{preload-ui,preload-tab,preload-extension-compat}.js`, renderer → `dist/renderer/`.
- `npm start`: runs `electron .` (the entry is `main` in `package.json`).
- `npm run build:main`, `npm run build:preload`, `npm run build:renderer`: rebuild a single target. `npm run dev:main` and `npm run dev:preload` are `--watch` variants that `npm run dev` does not use.
- Typecheck with `npx tsc --noEmit`. Vite/esbuild strips types without checking them, so a passing build does not mean the types are correct.
- `better-sqlite3` 13 is N-API and ships prebuilt binaries, so nothing is rebuilt against Electron on install. Since Electron 42 the `electron` package downloads its binary on the first run of `electron`, not at install.

Gotchas:
- `npm run dev` does not watch main or preload. After you edit `src/main/**` or `src/preload/**`, rebuild that target and restart Electron. Only renderer changes hot-reload.
- `npm run dev` has the form `a && b && c & sleep 2 && npm run start`. The shell backgrounds the whole build chain, so Electron can start before main and preload finish building and run a stale `dist/`. This comes from reading the shell semantics; it has not been reproduced.
- Dev mode is decided by `process.env.NODE_ENV !== 'production'` in `src/main/main.ts` and `src/main/TabManager.ts`. Vite lib mode leaves that expression unreplaced in `dist/main`. Because of this, `npm run build && npm start` still loads the UI from `localhost:5173`. To run the built renderer, use `NODE_ENV=production npm start`.
- **Never run `killall Electron`** (from `.agents/rules/killall-electron.md`). The editor and agent host is itself an Electron app. Stop only the PID you started.
- To try the app without touching the real profile, pass `--user-data-dir=<dir>` (Electron honours it for `app.getPath('userData')`). Add `--remote-debugging-port` / `--inspect` to drive it over CDP; `docs/EXTENSIONS.md` §6 has the recipe.
- One process per profile (`requestSingleInstanceLock` at the top of `main.ts`). If an instance is already running with the same profile, `npm start` / `npm run dev` exits at once with `[Main] Already running with this profile…` and the running instance, with its old code, opens a new window. Quit it first, or use your own `--user-data-dir`, which gets its own lock. Windows of separate processes are not cycled by Cmd+` and not shown together in App Exposé.
- The app icon is `resources/icon.svg`; `resources/icon.png` (1024 px, `rsvg-convert -w 1024 -h 1024 resources/icon.svg -o resources/icon.png`) is what the app loads: `app.dock.setIcon` on macOS, the window `icon` on Windows/Linux. `electron .` runs inside `node_modules/electron/dist/Electron.app`, so Finder, the Dock tooltip and the bold app name in the menu bar still say Electron; only a packaged bundle changes those. Do not add `productName` to `package.json` for this: `app.name` names the `userData` folder, and the profile would move.

## Architecture

There are three build targets, each with its own Vite config: `vite.main.config.ts`, `vite.preload.config.ts` and `vite.renderer.config.ts`. Main and preload are CJS library builds with `electron` and `better-sqlite3` marked external; main also keeps `electron-chrome-extensions` and `electron-chrome-web-store` external, because they find their own preload files through `require.resolve`. The renderer build uses `base: './'` so that `loadFile` works.

### Window composition (main process)

Each window, created in `createWindow` in `src/main/main.ts`, has:
- a frameless, transparent `BrowserWindow`;
- one `uiView` `WebContentsView` with the `preload-ui` preload, which hosts the overlay renderer (`src/renderer`, component `App`);
- one `WebContentsView` per tab, created lazily in `TabManager.initTabView`. A restored tab does not load until you switch to it.

Z-order is managed with `removeChildView` followed by `addChildView`, because the last view added ends up on top. The overlay is hidden by removing `uiView` from the window, not with CSS (see `TabManager.setUiMode`). Every view gets `TabManager.viewBounds()`: the full content area, or the area below a 28px title-bar strip while the `showWindowControls` setting is on (`src/main/windowControls.ts`). The window stays `frame: false`; the setting shows the traffic lights with `setWindowButtonVisibility` on macOS (elsewhere the strip draws its own minimize / maximize / close buttons) and loads a drag strip (`app-region: drag`) into the window's own webContents, which lies under all child views. The strip's page is `src/main/titleBarPage.ts`: back/forward/reload (stop while loading) on the left, in the middle two halves split at the window's centre, each aligned left: the active tab's URL (with a braille spinner while it loads) and the page's title, a click on either opening the omnibar like ⌘L (action `open-url`; only the text is `no-drag`), extension action icons and Search Tabs / History / Extensions / Settings buttons on the right (`TabManager.updateTitleBar` → `setTitleBarInfo`; clicks come back through `preload-ui` → `TabManager.titleBarAction`, extension popups through `titlebar:extension-popup`). Its background is the `titleBarColor` setting: `system` (light/dark grey), `page` (the active tab's `theme-color`, or else the most common colour of its top 8px, sampled with `capturePage` in `src/main/pageColor.ts`; internal pages fall back to the system colour) or `custom` (`titleBarCustomColor`). `setTitleBarColor` stores the mode, `pushTitleBarInfo` sends the resulting `color`, and the strip picks dark or white text and icons by WCAG contrast.

`windowManagers` is a `Map<BrowserWindow.id, TabManager>` in `main.ts`. All `ipcMain` handlers are global in `main.ts` and find the right manager through `BrowserWindow.fromWebContents(event.sender)`. The nav-gesture handlers are the exception: they find the tab by `webContents.id` through `hasTabWebContents`.

Hotkeys are Application Menu accelerators, not `globalShortcut`. This keeps them local to the app. Our menu items come from the command registry `src/shared/commands.ts` (title, category, accelerator), which feeds three places: the menu (`commandMenuItem` in `setupMenu`), the command palette, and the cheat sheet on `browser://home` (`keysOf` in `src/renderer/components/Hotkeys/hotkeyGroups.ts`). Outside macOS the Window menu's `close` role is re-bound to Ctrl+Shift+W, because its default Ctrl+W is Close Tab's. What each command does is in `HANDLERS` in `src/main/commands.ts`; the `Record<CommandId, …>` type makes a command without a handler a type error. To add a command: an entry in `COMMANDS`, a handler, and a `cmd('id')` in `setupMenu` if it belongs in the menu (otherwise it is palette-only). `hotkeyGroups.ts` is still hand-kept for the overlays' own keys and for Electron's role accelerators (zoom, full screen).

### Tab state (`src/main/TabManager.ts`)

- There are two orderings: `openOrder` (creation and visual order, used by the switcher's `search` intent from Cmd+P and Cmd+E) and `switchHistory` (MRU, with index 0 as the current tab, used by Ctrl+Tab's `navigate` intent and for choosing the fallback when a tab closes). Every tab add or remove must update both.
- Back/forward is Chromium's own history (`webContents.navigationHistory`). `tab.navHistory` (`entries` plus `currentIndex`) mirrors it: `syncNavHistory` refreshes it on every `did-navigate` and main-frame `did-navigate-in-page`, before the timeline and the title bar read it. Move a tab within its history with `goBack`, `goForward` or `goToHistoryIndex`, never with `loadURL`.
  - The session saves `getAllEntries()` as `navEntries`, with each entry's `pageState` (scroll position, form values). `initTabView` rebuilds a restored tab with `navigationHistory.restore` at `navHistory.currentIndex`; until then the tab keeps those entries in `savedEntries`. A session from before this, with URLs only, restores without page state.
  - Ask `canGoBack()` / `canGoForward()` rather than comparing indices: Chromium skips entries that a page added without a user gesture. It keeps at most 50 entries per tab, dropping the oldest, so indices shift.
  - This replaced the managed `loadURL` history of commit `5e52702`, which reloaded the page on back, lost its scroll position, and pushed a new entry on every `replaceState`. Electron 45 has no back/forward cache: back still reloads the page, but restores its scroll position.
- A tab opened from another tab's page (a link to a new tab, `window.open`, the context menu) keeps that tab as `openerId`, saved in the session. Back with nothing to go back to in its own history closes it and switches to the opener, as Chrome on Android does (`backClosesTab`, `closeToOpener`), from ⌘[, the title bar and the swipe alike. Only the active tab, and only while the opener is open; `closeTab` hands a closed tab's children to its own opener, as Chrome does. The title bar's back tooltip and the swipe's indicator (a cross instead of the arrow) show when back will close. The cross-tab timeline below does not close tabs.
- `window.open` and links to a new tab are allowed (`setWindowOpenHandler` with `createWindow`): the webContents Chromium created is adopted into the new tab's view (`TabData.adopt`, the last argument of `openTab` / `openTabInBackground`), so `window.opener`, `postMessage` and named targets work, which sign-in and payment popups need. `background-tab` (⌘-click) opens behind; anything else, a sized popup too, is a foreground tab. The preload comes through `overrideBrowserWindowOptions`; `outlivesOpener` keeps popups when their opener closes. A popup's `window.close()` destroys its webContents, and `initTabView`'s `destroyed` handler closes the tab (not while the window closes: `windowClosing`). Inside `destroyed`, `view.webContents` is already `undefined`, so code that walks tabs writes `tab.view?.webContents?.`. `new WebContentsView({ webContents: undefined })` throws: pass the key only with a webContents.
- Every tab that goes through `closeTab` (⌘W, back to the opener, extensions, agents) is pushed onto `closedTabs`, an app-wide stack of the last 25 that is kept in memory only. Each entry is saved in the same shape as a session tab, `navEntries` with page state included. Cmd+Shift+T (`reopenClosedTab`) restores it as a new tab id through `initTabView`'s restore path. The tab gets back its `openIndex` and its opener only in the window it was closed in, because tab ids are per window. Closing a whole window records nothing.
- Closing the active tab (unless the overlay stays open) fades it out over the tab that takes its place (`src/main/tabCloseFade.ts`): `closeTab` drops the tab from state at once, but its view goes back on top for 180 ms with a transparent base background and a user stylesheet animating `:root` opacity, and only then is removed and closed. Views have no opacity, and Chromium paints the canvas background outside the root's `opacity` and `filter`, so for the fade that background moves into fixed `:root::before`/`::after` boxes.
- Pressing Ctrl+Tab while the switcher is already open sends `tab-switcher-action` to the renderer instead of reopening the switcher (see `handleTabNavigate`).
- Back/forward across tabs (Ctrl+- / Ctrl+Shift+- on macOS, VS Code's Go Back / Go Forward) walks a per-window `timeline` of places `(tabId, navHistory index, url)`. `recordLocation` runs when the active tab navigates (`did-navigate`, main-frame `did-navigate-in-page`, after the `navHistory` mirror is updated) and in `switchToTab`; `closeTab` calls `forgetLocations`. `movingInTimeline` keeps the timeline's own tab switches from being recorded. The timeline is not saved in the session.

### Internal `browser://` pages

`browser://home`, `browser://settings` and `browser://downloads` are real tabs, not overlays. `openInternalPage` reuses an existing tab that has the same URL. The tab's view loads the renderer bundle with a hash (`#/home`, `#/settings`, `#/downloads`) and uses the **`preload-ui`** preload, so it gets the full `window.browserAPI`. `src/renderer/index.tsx` routes on the hash; anything else renders the overlay `App`. To add a page, add a branch for its hash in `index.tsx`; `TabManager` handles any `browser://<name>` generically. The scheme name is the constant `BROWSER_SCHEME`. History is not an internal page but an overlay mode (`'history'`), as are the extensions list (`'extensions'`, Cmd+Shift+E), find in page (`'find'`, Cmd+F) and the HTTP sign-in prompt (`'auth'`, see Load errors, crashes and HTTP auth). Navigating from an internal tab opens a new tab instead of replacing the internal one (see `navigateActiveTab`).

### Preloads

- `src/preload/preload-ui.ts` holds the only `contextBridge` surface (`window.browserAPI`) and its `declare global` type. Adding an IPC call means changing three places: the `ipcMain` handler in `main.ts`, the bridge object, and the `Window.browserAPI` type in the same file.
- `src/preload/preload-tab.ts` runs in every web page and exposes nothing to the page; its one change to the page's own world is the DRM watch (`drmNotice.ts`, see User agent and DRM). In Chromium's `chrome-error://` document of a failed load it draws the error page (`errorPage.ts`). It implements the macOS two-finger swipe for back/forward. DOM wheel events carry no phase, and Electron's `input-event` gives only the event type, so the gesture is rebuilt from timing and from the shape of the deltas:
  - a gesture ends after 150 ms without wheel events (checked in the next frame, since a busy main thread holds wheel events back), or when the deltas rise again or turn back after inertia;
  - its owner is decided once, from the first pixels: a vertical start, a cancelled wheel, a box on the scroll chain that can still scroll that way, or `overscroll-behavior-x` give the whole gesture to the page;
  - inertia, a run of smoothly decaying deltas, does not move the arrow. Its start counts as the release, and navigation is decided then, so pulling back before lifting cancels;
  - it asks `nav-can-navigate` for back/forward availability, the macOS "Swipe between pages" setting, and the time since the tab last navigated by swipe, so the leftover inertia of that swipe is ignored on the new page (or on the opener, when the swipe closed the tab). In that window a gesture counts as leftover until its deltas speed up twice in a row, which only fingers do: a page that was not drawing yet gets its first events merged into one large delta, so a run of decay cannot be required;
  - it draws a Chromium-style arrow (a cross when back closes the tab) inside a closed shadow root and sends `nav-gesture-back` or `nav-gesture-forward`.

  The thresholds are constants at the top of the file and were tuned on synthetic CDP wheel events only; `DEBUG = true` logs every decision to the tab's DevTools console. A swipe over an iframe is not seen, because the preload runs in the main frame only. Keep page injection minimal; this is a core principle of the project (see `docs/1-concept.md`).
- `preload-ui` also calls `injectBrowserAction()` from `electron-chrome-extensions`, which exposes `window.browserAction` (extension actions, badges, popups) to the overlay and internal pages.
- `preload-ui` is also the preload of each window's own webContents, which hosts the title-bar strip (`browserAPI.titleBarAction` / `titleBarExtensionPopup`, accepted by `main.ts` only from that webContents). Do not give a second preload its own copy of `injectBrowserAction()`: Vite then splits it into a shared chunk, and a sandboxed preload cannot `require` it.
- `src/preload/preload-extension-compat.ts` is a session preload, not a view preload. It runs only in extension service workers and `chrome-extension://` pages. It aliases Chromium's native `browser` namespace to the library-patched `chrome`, and it forwards `chrome.runtime.lastError` to the native runtime, which the library's copy loses (see `docs/EXTENSIONS.md` §4). It must stay registered after the library's preload.

### Extensions (`src/main/extensions.ts`)

`electron-chrome-extensions` and `electron-chrome-web-store` run in `session.defaultSession`; `setupExtensions` is awaited before any window is created. Invariants when touching tabs:
- every tab view is passed to `trackTab` in `initTabView` (tab ID for extensions = `webContents.id`), and `switchToTab` calls `markActiveTab`;
- the library calls back into `TabManager` (`openTabForExtension`, `switchToTabByWebContentsId`, `closeTabByWebContentsId`); `closeTab` removes the tab from state *before* closing its view, so the library's `destroyed` → `removeTab` echo is a no-op. The echo cannot close a tab whose page was destroyed from elsewhere (a popup's `window.close()`): `view.webContents` is `undefined` by then and the lookup finds nothing. `TabManager`'s own `destroyed` handler, registered before `trackTab`, does;
- **do not add always-on `session.webRequest` listeners**: any listener disables `chrome.webRequest` and `declarativeNetRequest` for all extensions (electron/electron#55700).

Action popups are our own framed child windows (`src/main/extensionPopup.ts`), not the library's `PopupView`, which `extensions.ts` swaps out on `browser-action-popup-created`. Such windows have no `TabManager`, and the Close Tab (`CmdOrCtrl+W`) handler in `main.ts` closes them with `win.close()`.

### Load errors, crashes and HTTP auth (`loadErrors.ts`, `tabCrash.ts`, `httpAuth.ts`)

- A failed main-frame load commits an empty `chrome-error://chromewebdata/` document under the failed URL: an entry of the tab's history, so Reload, back and forward retry the page, but with no `did-navigate`. `watchLoadErrors` records the error at `did-fail-load` (not `ERR_ABORTED`, -3: a stop, a download), and `initTabView`'s callback moves `tab.url` and `navHistory` there. The error page's title (the host) is not a history visit (`showsLoadError`). `preload-tab` draws the page (`src/preload/errorPage.ts`) from `load-error:get`, with Chrome's wording for the common net errors; its Reload sends `load-error:retry`.
- Electron refuses every invalid certificate (`certificate-error`). The error page of a refused main-frame certificate has Advanced → Proceed (`load-error:proceed`, honoured only while that tab shows that error, sent only on a trusted click), which adds an exception for host + fingerprint + error, in memory until quit, and reloads. Subresources are refused unless their host has one.
- `render-process-gone` (not `clean-exit`, not while quitting): the crashed view stays white. The active tab asks with a sheet (Reload / Close Tab / Cancel, `askAboutCrash`); a background tab reloads when switched to (`switchToTab` checks `isCrashed()`). Several tabs of one site can share a renderer and crash together.
- Without a `login` handler Electron cancels every HTTP auth request, and the page shows the server's 401 body. `initTabView` queues each request of a tab (`httpAuth.ts`), and the overlay shows the active tab's first one in mode `'auth'` (`AuthPrompt`): `setUiMode` turns `'hidden'` into `'auth'` while the active tab has one waiting (`authMode`), so a background tab asks once it is switched to, and a prompt never replaces another open dialog. Sign In (`auth:submit`) answers every waiting request of the tab for the same server and realm; leaving the mode any other way (Escape, Cancel, the backdrop, another dialog, a tab switch) cancels the tab's requests. Credentials stay only in Chromium's own auth cache for the run. A `login` without a tab (`app`'s event, e.g. a service worker) is not handled.
- PDFs open in Chromium's built-in viewer (component extension `mhjfbmdgcfjbbpaeojofohoefgiehjai`) without `plugins: true`.

### Find in page (`src/main/findInPage.ts`)

Cmd+F opens the `'find'` overlay mode (`FindBar`). Electron's native `findInPage` has no regex, so matching runs in our own engine. The engine is a self-contained function, serialized with `toString()` and run on demand through `executeJavaScriptInIsolatedWorld` (world `1717`). Because of the serialization it must not reference anything outside its own body. The engine never modifies the DOM: matches are `StaticRange`s painted with the CSS Custom Highlight API, and the `::highlight()` CSS goes in through `insertCSS`, which the page's CSP does not block. Cmd+Enter is a trusted click through `sendInputEvent` at the match's centre, with CSS px multiplied by the zoom factor; if another element covers that point, the engine falls back to a synthetic click. Leaving `'find'` mode is handled in `setUiMode` → `endFind`. A plain close keeps the active match selected and focuses its link, as Chrome does. Only the main frame is searched, and text inside shadow roots and form fields is not.

### Quick Open and Go to Heading

The Cmd+P box (`TabSwitcher`, intent `'search'`) works like VS Code's Quick Open: a first character `>`, `@`, `#` or `?` replaces the tab list with a list from `src/renderer/components/QuickOpen/QuickOpen.tsx` (commands, headings of the page, history, help). Cmd+Shift+P and Cmd+Shift+O open the box with `>` or `@` typed: `showTabSwitcher(intent, query)` puts the query in the `update-ui-mode` payload. While a prefix list is shown, `TabSwitcher`'s own keydown handler stands aside and `QuickPick` handles the keys. The palette runs a command with the `commands:run` IPC, which hides the overlay first so that page commands act on the tab.

Go to Heading (`src/main/pageOutline.ts`) is built like find in page: a serialized engine in isolated world `1718`, no DOM changes, the selected heading painted with the Custom Highlight API. Moving the selection scrolls the page (`outline:preview`); leaving the `@` list or closing the overlay without choosing scrolls everything back (`outlineCancel`, also called from `setUiMode`). Enter keeps the position, Cmd+Enter also copies the heading's URL with its fragment.

### Persistence (all files in `app.getPath('userData')`)

- `session.json` holds windows, bounds, tabs with their `navHistory`, `navEntries` and `favicon`, and both orderings. It is saved with a 1-second debounce on every state change and once more in `before-quit`, after which `isQuitting` blocks further saves.
- `session-cookies.json`: on quit, cookies with no expiry are written here; on startup they are restored as persistent cookies with a 1-year expiry.
- `settings.json` is merged over `DEFAULT_SETTINGS` in `main.ts`.
- `site-permissions.json` holds remembered permission decisions, `{ origin: { key: 'allow' | 'block' } }` (see Site permissions).
- `history.db` is managed by `HistoryManager` on better-sqlite3. It uses WAL mode and a unique index on `url`; an upsert bumps `visit_count`, and the table is trimmed to 50,000 rows. On first run it migrates a legacy `history.json` and then deletes it.
- `downloads.json` is the list on `browser://downloads` (see Downloads), newest first, at most 500 entries.

### Downloads (`src/main/downloads.ts`)

`setupDownloads` owns `session.defaultSession`'s `will-download`. With "Ask where to save each file" off, it saves into `downloadPath` (or the system Downloads folder) and adds " (1)", " (2)"… when the name is taken by a file or by a running download; with it on, Electron's save dialog opens in that folder. Chromium writes straight to the final name while downloading (there is no `.crdownload`), and deletes the partial file on cancel and on quit.
- Each download is a `DownloadEntry`; live `DownloadItem`s are kept beside them for pause/resume/cancel. `speed`, `canResume` and `missing` (a completed file that is gone) are worked out when an entry is sent and never saved.
- Pages get `downloads:changed` deltas (`{ upsert, remove }`) through `sendToInternalPages`: at once on a state change, at most every 250 ms while bytes arrive. The page reads the whole list again on `focus`, so a file deleted meanwhile shows as Deleted.
- A download running at quit is saved as running and loaded as `interrupted`; Retry downloads the URL again as a new entry (no resume across restarts). A download whose save dialog was cancelled is not listed.
- While downloads run, `setProgressBar` on every window shows their overall progress (the Dock icon on macOS), indeterminate when no length is known; macOS bounces the Downloads stack when a file finishes.
- "Clear all browsing data" and `clearDataOnExit` also clear the list; running downloads stay.

### Settings

The main process owns `browserSettings`, and the renderer reads and writes it over IPC (`settings:get` / `settings:set`).
- DNT/Sec-GPC, third-party cookie stripping and image blocking are `session.defaultSession.webRequest` listeners that `syncWebRequestHandlers` registers only while their setting is on (see Extensions above). A change applies to pages loaded afterwards.
- A `pageZoom` change is pushed to existing tabs, and a `showWindowControls` change to every open window. `enableJavascript` applies only to tab views created after the change, since it is read in `initTabView`.
- The defaults exist in two places, `DEFAULT_SETTINGS` in `main.ts` and the defaults object in `src/renderer/components/Settings/Settings.tsx`. Keep them in sync.

### Site permissions (`src/main/sitePermissions.ts`)

Without handlers Electron grants every permission (camera, microphone, location, …) to every page silently and has no prompt UI. `setupSitePermissions` installs both `setPermissionRequestHandler` and `setPermissionCheckHandler` on `session.defaultSession` before any window exists.
- The policy is three lists in that file: `ALWAYS_ALLOW`, `ASK` (plus `media` → `camera`/`microphone` and `openExternal` → `openExternal:<scheme>`), and everything else blocked. `chrome-extension://` and `devtools://` pages get everything.
- The prompt is `dialog.showMessageBox` on the tab's window: Allow / Block (Block is the default), "Remember for this site". Prompts run one at a time; identical ones share a result. Decisions are keyed by the top-level origin; a cross-origin iframe asks on behalf of the page.
- Remembered decisions go to `site-permissions.json`; unremembered ones last until quit. `browser://settings` → Site Permissions lists both (`permissions:*` IPC, `permissions:changed` refreshes the page).
- The check handler is a boolean: an undecided permission reads as `denied` in `navigator.permissions.query` and `Notification.permission`, while the request still prompts. Keep `fileSystem` allowed in the check handler: once a check handler exists, Electron takes the status of every picked file from it.

### Agents over MCP (`agentAccess.ts`, `agentTools.ts`, `mcpServer.ts`)

AI agents read and control only the tabs the user shares; setup and the tool list are in `docs/AGENT_MCP.md`.
- `mcpServer.ts` speaks MCP (newline-delimited JSON-RPC) on a Unix socket, `userData/mcp/agent.sock` (owner-only), or a socket in `os.tmpdir()` when that path is over the 104-byte limit. Agents run `bin/pure-browser-mcp.cjs`, which only pipes stdio to the socket and computes the same path: keep `agentSocketPath` and the script in step. There is no TCP port and no browser-wide CDP endpoint.
- `agentAccess.ts` holds the grants: per tab (`webContents`), a set of allowed sites (`siteOf`: host without `www.`, or the single file for `file:`). A tab on a site not in its set is `paused`. Grants are in memory only. Sharing comes from the `agent.shareTab` command (Cmd+Shift+A) or from Allow in the prompts of `open_tab` / `navigate` to a new site / `request_access` (`dialog.showMessageBox`, Deny by default, one at a time).
- `agentTools.ts` works through the tab's own `webContents.debugger` and exposes fixed operations only, never raw CDP: a page session can read every site's cookies. Reads are re-checked after they return and dropped if the tab left its allowed sites meanwhile (`readTab` in `mcpServer.ts`).
- `browser://` pages are never offered (`TabManager.agentTabs`). The title bar (`TitleBarInfo.agent`) and the tab switcher (`TabInfo.agent`) mark shared and paused tabs; `TabManager.refreshAgentState` redraws both when a grant changes.

### CSP and security warnings

`index.html` contains a strict CSP meta tag. `vite.renderer.config.ts` replaces it with a permissive one in dev only, because Vite HMR needs `eval`. Both allow `img-src data:` and nothing remote: tab icons reach the switcher as data URLs that `src/main/favicon.ts` fetches through the tab's session on `page-favicon-updated` and shrinks to 32px (an `.ico` is cut to one image); extension icons come over `crx://`, which the library registers with `bypassCSP`. Header-based CSP was tried and then replaced with the meta tag (commits `c037982` → `06b2525` → `40cd214`). `ELECTRON_DISABLE_SECURITY_WARNINGS` is set on purpose in `main.ts`, because tabs load arbitrary sites.

### User agent and DRM

`src/main/userAgent.ts` sets `app.userAgentFallback` to Chrome's own string: no `pure-browser/…` or `Electron/…` token, version reduced to `<major>.0.0.0`. With Electron's default, open.spotify.com serves its "Open App" page, where a click on a track only reloads the page with `?go=1&fallback=getapp`. Stock Electron has no Widevine CDM (`requestMediaKeySystemAccess('com.widevine.alpha')` → `NotSupportedError`), so DRM sites (Spotify, Netflix) still do not play; that needs castLabs' ECS build of Electron.

Chromium tells the browser nothing when a key system is refused (no permission request, no console message), and players such as Spotify's just leave Play disabled. So `src/preload/drmNotice.ts` replaces `Navigator.prototype.requestMediaKeySystemAccess` in the main world (`contextBridge.executeInMainWorld`) with a Proxy that returns Chromium's own promise and only watches it; the visible difference is `toString()` without the name. On a `NotSupportedError` for anything but Clear Key it asks `drm:unavailable` (`src/main/drmNotice.ts`), which allows one notice per site per run, and the page then shows a toast in a closed shadow root. Spotify probes at page load, so the toast comes before any click on Play.

## Conventions

These come from `docs/DEVELOPER_GUIDE.md`. That file says `Component.vue`, but the project uses Solid, so read it as `.tsx`.
- Each component gets its own folder: `src/renderer/components/Foo/Foo.tsx` plus `Foo.css`. The file name matches the main export.
- CSS uses BEM-style classes: `.Foo__element` for elements and `.Foo__element.--modifier` for modifiers, styled with Tailwind `@apply` (see `TabSwitcher.css`). PostCSS has no nesting plugin, so write selectors flat. Move the CSS into its own file once a component goes past about 400 lines.
- When importing from outside the current folder or component module, use the `@/` alias. It is configured in `tsconfig.json` and in all three Vite configs, though existing code mostly uses relative paths.
- In the overlay, `body` and `#root` are transparent and set to `pointer-events: none`; overlay components opt back in with `pointer-events-auto`. A click on the backdrop or a press of Escape calls `browserAPI.hideUi()`.
- Commits follow Conventional Commits, with `/`-nested scopes where they help, e.g. `feat(renderer/TabSwitcher): …` or `fix(main/security): …`.
