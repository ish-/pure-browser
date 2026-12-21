# Window composition

What a browser window is made of, in the main process. The title bar strip and the colours of the strip and the page border: [title-bar.md](title-bar.md). Tabs: [tabs.md](tabs.md). The overlay: [overlay.md](overlay.md).

Each window, created in `createWindow` in `src/main/main.ts`, has:
- a frameless, transparent `BrowserWindow`;
- one `uiView` `WebContentsView` with the `preload-ui` preload, which hosts the overlay renderer (`src/renderer`, component `App`);
- one `WebContentsView` per tab, created lazily in `TabManager.initTabView`. A restored tab does not load until you switch to it (one kept awake does, behind the others). Only the tab in front, a tab waiting under it (`pendingShow`), tabs kept awake and tabs shared with an agent are visible; every other tab view is hidden with `setVisible(false)` (`TabManager.syncTabVisibility`), so its page reads `hidden`, draws no frames and runs throttled timers, as a background tab does in Chrome. A view covered by another is still `visible` to Chromium, with `requestAnimationFrame` at 60 fps. A webContents Chromium created (an adopted one, see [tabs.md](tabs.md#openers-and-popups)) never reads `hidden`, whatever its view does, even taken out of the window: those tabs keep rendering in the background.

A window shows one `TabManager` (a tab set; Workspaces will make one per space), and a tab set can leave its window (`detach`) and go into another (`attachTo`, with that window's overlay): its tab views move with their pages running, as a single tab does (see [tabs.md](tabs.md#moving-a-tab-to-another-window)). What a window does for the set it shows (resize and full screen, handing the keyboard back, the notices, the link hint, `close`/`closed`) is wired once per window in `TabManager.wireWindow`, and each handler asks the window for its set now (`windowSpace`). A detached set has no `mainWindow` or `uiView` (both `null`): its pages go on hidden, out of any window, a page it makes (a popup) loads there too, and it shows nothing; whatever needs the window returns early without it, and `syncTabVisibility` counts all its tabs out of sight, so they freeze and sleep as background tabs do, the active one too. Write new code that needs the window or the overlay so (the types make it). Extensions keep its tabs in the window they were last shown in until it is attached again. `main.ts` does not detach yet; the e2e tests do (`tests/e2e/workspaces.test.ts`).

Closing the window destroys only its own webContents: a `WebContentsView`'s page, attached or not, keeps its renderer until closed (measured on Electron 45.8). So on `closed` `TabManager.closePages` closes the overlay's page and every tab's; before that each closed window left them running until quit, ~70 MB per page in the task manager.

## Z-order and visibility

Z-order is managed with `addChildView`: the last view added ends up on top, and adding a view that is already a child only moves it, to that index of the resulting list (`TabManager.placeUnder`). Do not remove a tab's view to reorder it: removing hides its page, and it gets `visibilitychange` twice. The overlay is hidden by removing `uiView` from the window, not with CSS (see `TabManager.setUiMode`).

## Bounds and the page border

Every view gets `TabManager.viewBounds()`: the full content area, or the area below a 28px title-bar strip while the window's title bar is pinned, in full screen too (there without traffic lights, buttons from the left edge), but not while a page is in full screen of its own (`requestFullscreen`; `src/main/pageFullScreen.ts`, set on the window's `enter-html-full-screen`, which comes before `enter-full-screen`, and cleared on `leave-html-full-screen` or `leave-full-screen`, as the latter can come alone) (`src/main/windowControls.ts`; above a page border the strip ends up to 4px sooner, as the border takes the room under its buttons: `titleBarInset`. The buttons stay level with the traffic lights, which `setWindowButtonPosition` does not move on a frameless window, measured).

Tab views sit inside a border of `pageBorderWidth` px (default 6, 0 for none, none in full screen) with corners rounded to `pageBorderRadius` (`View.setBorderRadius`); the border is the window's own background (`BrowserWindow.setBackgroundColor`), in the colour of `pageBorderColor` (`titleBar`, `system`, `page` or `custom`), which `pushTitleBarInfo` works out and hands to `src/main/pageBorder.ts`; the pinned strip then drops its bottom edge (`framed`). A plain `View` under the tabs does not show: the window's own webContents lies over it and paints that background, opaque (`#333333` measured, the `backgroundColor` of `createWindow`). So that webContents always holds a page that leaves the background visible: the strip, or an empty `data:` page while the strip is not pinned (`BACKDROP_URL` in `windowControls.ts`); `about:blank` is painted `#121212` in dark mode.

The overlay keeps the whole area. The border is not a drag handle.

## Keyboard focus

Once it has loaded a page (the strip, or the empty page while the strip is not pinned), the window's own webContents takes the keyboard: whenever the window becomes key on macOS (Electron's `BrowserWindow::OnWindowFocus` calls `RestoreFocus` on it, which focuses it), when the strip loads, and on a click on it. Its `focus` handler and the window's `focus` handler in the `TabManager` constructor hand the keyboard back to the overlay or the active tab (`focusFront`).

## Windows and IPC

`windowManagers` is a `Map<BrowserWindow.id, TabManager>` in `main.ts`. All `ipcMain` handlers are global in `main.ts` and find the right manager through `BrowserWindow.fromWebContents(event.sender)`. The nav-gesture handlers are the exception: they find the tab by `webContents.id` through `hasTabWebContents`.
