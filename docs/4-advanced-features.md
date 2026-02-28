# Minimal Electron Browser: Advanced Implementation Concepts

This document expands on the core implementation details to cover advanced browser features: JavaScript injection, navigation history, and extension support.

## 1. Injecting JavaScript into `WebContentsView`

Yes, injecting JavaScript into a `WebContentsView` is fully supported and is a core part of building browser features (like native adblockers, dark mode, or extracting page titles).

There are two primary ways to achieve this:

### A. Preload Scripts (Recommended for Security)
Preload scripts run before the web page's DOM is loaded but have access to Node.js APIs (if configured) and the DOM. This is the safest way to bridge communication between the web page and the Main Process.

```javascript
// main.js
const { WebContentsView } = require('electron');
const path = require('path');

const view = new WebContentsView({
  webPreferences: {
    preload: path.join(__dirname, 'preload-tab.js'),
    contextIsolation: true, // Crucial for security
    sandbox: true
  }
});
view.webContents.loadURL('https://example.com');
```

```javascript
// preload-tab.js
const { contextBridge, ipcRenderer } = require('electron');

// Expose safe APIs to the web page (if needed)
contextBridge.exposeInMainWorld('browserAPI', {
  sendTitle: (title) => ipcRenderer.send('page-title-updated', title)
});

// Or, just manipulate the DOM quietly in the background
document.addEventListener('DOMContentLoaded', () => {
    // Inject custom CSS
    const style = document.createElement('style');
    style.textContent = `body { background-color: #111 !important; color: #eee !important; }`;
    document.head.appendChild(style);
});
```

### B. `webContents.executeJavaScript()`
You can run JavaScript directly in the context of the page from the Main process. This is useful for one-off actions or extracting data dynamically.

```javascript
// In Main Process, after the page has loaded:
view.webContents.executeJavaScript(`
  document.querySelector('h1').innerText;
`).then((result) => {
  console.log('H1 Text:', result);
});
```

## 2. Navigation (Back/Forward)

A `WebContentsView` encapsulates its own `webContents` object, which inherently manages its own navigation history (just like a normal Chromium tab).

You interact with this history using the `webContents` API from the Main Process.

### The API:
*   **`view.webContents.goBack()`:** Navigates to the previous page.
*   **`view.webContents.goForward()`:** Navigates to the next page.
*   **`view.webContents.canGoBack()`:** Returns a boolean indicating if going back is possible.
*   **`view.webContents.canGoForward()`:** Returns a boolean indicating if going forward is possible.

### Implementation Flow:
1.  **Hotkey Pressed:** User presses `Cmd+[` (Back) or `Cmd+]` (Forward).
2.  **Main Process Intercepts:** The Main process catches this local shortcut.
3.  **Find Active Tab:** The Main process determines which `WebContentsView` is currently active (visible and focused).
4.  **Execute Navigation:**
    ```javascript
    const activeView = getActiveTab();
    if (activeView.webContents.canGoBack()) {
      activeView.webContents.goBack();
    }
    ```

## 3. Browser History Implementation

Chromium (and by extension, Electron) does *not* automatically persist a global browsing history across application restarts out-of-the-box in the way a consumer browser does. It only keeps the in-memory back/forward history for the current session of a specific `webContents`.

To implement a persistent global browser history (which your Floating Menu needs for fuzzy searching), you must build it manually.

### The Architecture:
1.  **The Database:** Use a lightweight embedded database like SQLite (via `better-sqlite3`) or a JSON file store (via `electron-store` for simpler implementations).
2.  **Tracking Navigation Events:** Listen for navigation events on every `WebContentsView` you create.
    ```javascript
    view.webContents.on('did-navigate', (event, url) => {
      // The user navigated to a new URL in the main frame.
      const title = view.webContents.getTitle();
      const timestamp = Date.now();
      
      // 1. Save this to your SQLite database/store
      database.saveHistoryEntry({ url, title, timestamp });
      
      // 2. Notify the Floating Menu UI to update its fuzzy search index
      floatingMenu.webContents.send('history-updated', { url, title });
    });
    ```
3.  **Fuzzy Searching:** When the user types in the Omnibar (`Cmd+T`), the Floating Menu queries this history database (via IPC to the Main Process, which does the SQLite lookup) and displays matches.

## 4. Extension Engine Support

Supporting Chrome/WebExtensions in Electron is historically the most difficult part of building an Electron browser. Electron does *not* have full parity with Chrome's extension API.

### The Current State of Electron Extensions:
Electron provides the `session.loadExtension(path)` API. It supports *some* Manifest V2 and V3 features, but it is incomplete.

### What Usually Works:
*   Content Scripts (injecting JS/CSS into pages).
*   Background Scripts / Service Workers (basic logic).
*   Some `chrome.storage` and `chrome.tabs` APIs.
*   Popup pages (clicking an extension icon).

### What is Missing or Flaky:
*   **No Native Extension UI:** Electron does not provide an "Extensions Menu" or an address bar to pin extension icons to. You have to build the entire UI for managing and interacting with extensions yourself (e.g., rendering the popups manually).
*   **API Gaps:** Many obscure `chrome.*` APIs are simply stubbed out or will throw errors. Complex extensions (like high-end password managers or advanced developer tools) often break.
*   **Web Request Interception:** While Electron supports `session.webRequest`, making it play nicely with extensions that also try to modify requests (like `uBlock Origin`) can be very complicated.

### Implementation Strategy for Extensions:
If you want to support extensions in your minimal browser:

1.  **Loading:**
    ```javascript
    const { session } = require('electron');
    // Load an unpacked extension directory
    await session.defaultSession.loadExtension('/path/to/unpacked/extension');
    ```
2.  **Handling Popups (The Hard Part):**
    When an extension indicates it wants to show a popup (e.g., via `chrome.browserAction`), Electron fires events, but you have to manually parse the extension's `manifest.json`, find the popup HTML file, create a new `BrowserWindow` or `WebContentsView`, load that HTML file into it, and position it on the screen.
3.  **The "Minimal" Compromise:**
    Because your browser is keyboard-centric and minimalist (no toolbars), determining *where* and *how* a user activates an extension popup is a design challenge. You might need a specific hotkey (e.g., `Cmd+E`) to spawn a Floating Menu list of installed extensions, and selecting one opens its popup.

### Alternative to Extensions (The Arc/Zen Way for Basics):
For features like Adblocking, instead of writing an extension engine to run generic Chrome extensions, it is often more performant to build the core features natively into the Main Process using Electron's `session.webRequest.onBeforeRequest` to block tracking domains directly, bypassing the need for extension support entirely.
