# Minimal Electron Browser: Implementation Details

Implementing the concept requires careful choices regarding Electron APIs, especially concerning how multiple concurrent pages ("tabs") are rendered side-by-side or stacked within a single window.

## Variants for Rendering Pages in Parallel

To open multiple pages in parallel in the same window (without a standard tab bar), Electron provides a few methods. Here is a breakdown of the possibilities:

### Variant A: `WebContentsView` (Recommended / Modern)
*   **What it is:** Introduced structurally around Electron 30+, `WebContentsView` is the modern replacement for `BrowserView`. It allows you to compose multiple independent WebContents inside a single `BaseWindow` or `BrowserWindow`.
*   **How it works:** You create multiple `WebContentsView` instances. Each acts as a tab. You attach all of them to your main `BrowserWindow`'s `contentView`. To switch tabs, you simply manage their z-index (who is on top) or toggle their visibility, while keeping them all sized to 100% of the window dimensions.
*   **Pros:** Native performance, robust architecture, officially supported and actively maintained by the Electron team. Completely isolates web pages from the main window's DOM.
*   **Cons:** Requires modern Electron versions.

### Variant B: `BrowserView` (Legacy)
*   **What it is:** The predecessor to `WebContentsView`. 
*   **How it works:** You use `window.addBrowserView()`, `window.setTopBrowserView()`, and `window.removeBrowserView()`.
*   **Pros:** Same as Variant A, but works on older Electron versions.
*   **Cons:** Deprecated in favor of `WebContentsView` in recent Electron versions. 

### Variant C: `<webview>` Tag
*   **What it is:** A custom DOM element based on Chromium's webview architecture. You would have a single hidden Main Renderer process that holds multiple `<webview>` tags in its HTML (`<webview src="..."></webview>`).
*   **Pros:** Easier to style with CSS (flexbox/grid) if you wanted tiling window management inside the browser.
*   **Cons:** Strongly discouraged by the Electron team. It relies on a deprecated Chromium architecture, suffers from significant performance overhead, requires `webviewTag: true` in preferences, and has massive security and lifecycle management caveats. **Not recommended for a browser.**

### Variant D: Iframes
*   **What it is:** Standard HTML `<iframe>`.
*   **Cons:** Fundamentally incompatible with building a generic web browser. Many modern sites block iframe embedding via `X-Frame-Options` or `Content-Security-Policy: frame-ancestors`.

**Verdict:** **Variant A (`WebContentsView`)** is the absolute best and only reliable path forward for a modern Arc/Zen vertical-style abstraction.

## Implementing the UI Overlays (Floating Menu)

To achieve the ephemeral UI over the user's web pages:

1.  **The Overlay View:** Create a dedicated `WebContentsView` specifically for the UI.
2.  **Transparency:** Instantiate its `webPreferences` with a transparent background.
    ```javascript
    // In Main Process
    const uiView = new WebContentsView({
      webPreferences: {
        transparent: true,
        preload: path.join(__dirname, 'preload-ui.js')
      }
    });
    ```
3.  **Z-Indexing:** Always ensure `uiView` is the top-most view.
4.  **Visibility Toggling:** When the user isn't using a shortcut, either resize `uiView` to 0x0 or remove it from the window to allow mouse events to pass through to the web pages underneath. When a hotkey is pressed, resize/re-add it to overlay the center of the window and call `uiView.webContents.focus()`.

## Hotkey Management

Do not use `globalShortcut` for core browser actions unless you want the browser to react even when minimized (which you likely don't).

Instead, use standard Application Menu accelerators or local shortcut libraries (like `electron-localshortcut`).

```javascript
// Using standard Menu for local app-level shortcuts
const template = [
  {
    label: 'Browser Actions',
    submenu: [
      {
        label: 'Omnibar',
        accelerator: 'CmdOrCtrl+T',
        click: () => {
          showFloatingMenu('omnibar');
        }
      },
      {
        label: 'Tab Switcher',
        accelerator: 'CmdOrCtrl+P', // and map Ctrl+Tab via local shortcut
        click: () => {
          showFloatingMenu('tabs');
        }
      },
      {
        label: 'Close Tab',
        accelerator: 'CmdOrCtrl+W',
        click: () => {
          closeCurrentTab();
        }
      }
    ]
  }
];
Menu.setApplicationMenu(Menu.buildFromTemplate(template));
```

## Fuzzy Search & Aliases

In the UI Overlay Renderer (React/Vanilla JS):
*   Maintain a local state of `aliases` (e.g., `{ "gh": "github.com", "r": "reddit.com" }`).
*   Receive a list of open tabs via IPC from Main.
*   Use `fuse.js` to search through tabs or history. 
*   When user output doesn't match a URL or an alias, treat it as a search query (e.g., prepend `https://google.com/search?q=`).
