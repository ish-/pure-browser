# Concept

## Vision

A keyboard-centric, distraction-free browser on Electron. The browser gets out of the way and shows web pages as natively and cleanly as possible. The browser's own UI (omnibar, tab switcher, history, extensions) is made of ephemeral overlays that appear on a hotkey and disappear once the action is done.

## Principles

1. **Keyboard first.** Every action is a hotkey or a command; the command palette (⌘⇧P) lists them all, and the hotkeys can be reassigned.
2. **No permanent chrome.** No tab bar, no address bar, no sidebars: the window is the page. The one exception is optional: a thin title bar strip (the page's title and address, back/forward, a few buttons), which each window can pin or leave to slide in when the pointer reaches the top edge.
3. **Ephemeral overlays.** All interaction with the browser itself happens in a transparent overlay above the page. When not in use, it is taken out of the window: it takes no space and no clicks.
4. **Native feel, minimal injection.** To keep pages fast and compatible, injecting into them (content scripts, DOM changes) is avoided. Browser UI is kept apart from page content with Electron's native view composition. The little a preload must do inside a page is kept small and drawn in closed shadow roots.

## Key actions

- **Omnibar (⌘T, ⌘L):** a URL, a search (with an engine's shortcut, e.g. `wi` for Wikipedia) or a page from history; in a new tab from ⌘T, in the current one from ⌘L.
- **Tab switcher (⌘P, ⌘E, Ctrl+Tab):** open and archived tabs, filtered by words as you type; Ctrl+Tab goes through them in recently used order. A first `>`, `@`, `#` or `?` turns the box into commands, the page's headings, history or help.
- **Close tab (⌘W):** goes back to the tab used before.

The full list of hotkeys is on `browser://home`.

## Why `WebContentsView`

Each tab is a `WebContentsView` in the window, and so is the overlay. The alternatives were weighed at the start: `BrowserView` is deprecated in its favour; `<webview>` is discouraged by the Electron team (performance, security, lifecycle); iframes are refused by most sites (`X-Frame-Options`, `frame-ancestors`).
