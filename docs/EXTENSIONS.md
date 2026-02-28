# Web Extensions in Electron

> This document provides a comprehensive overview of Chrome/WebExtension support in Electron,
> what is available out-of-the-box, what needs to be built, and which libraries and projects
> can accelerate the implementation for **pure-browser**.

---

## 1. Electron's Built-in Extension Support

Electron ships with **partial** Chrome Extension API support. It was originally designed for
DevTools extensions but has been gradually expanding toward general-purpose extension support.

### 1.1 Loading Extensions

```js
const { session } = require('electron');

// Load an unpacked extension directory (no .crx support)
const ext = await session.defaultSession.loadExtension('/path/to/unpacked/extension');
console.log('Loaded:', ext.id, ext.name);
```

| Constraint | Detail |
|---|---|
| Format | **Unpacked only** — `.crx` files are not supported |
| Persistence | Extensions must be re-loaded on every app launch |
| Session | Only **persistent** sessions — in-memory sessions throw an error |
| Manifest | Both V2 and V3 are partially supported (V3 improving in Electron ≥ 35) |

### 1.2 Supported Manifest Keys

| Key | Notes |
|---|---|
| `name`, `version`, `author`, `short_name` | Metadata — fully supported |
| `manifest_version` | 2 and 3 |
| `permissions` | Standard permissions array |
| `host_permissions` | Manifest V3 only |
| `content_scripts` | Fully supported |
| `background` | Manifest V2 (background pages) |
| `devtools_page` | Fully supported |
| `default_locale` | i18n support |
| `minimum_chrome_version` | Version gate |

> [!WARNING]
> `action` / `browser_action` / `page_action` — **NOT supported natively**.
> Electron has no built-in toolbar or extension button UI. You must build this yourself or use
> `electron-chrome-extensions`.

### 1.3 Supported `chrome.*` APIs

#### Fully Supported

| API | Notes |
|---|---|
| `chrome.devtools.inspectedWindow` | All features |
| `chrome.devtools.network` | All features |
| `chrome.devtools.panels` | All features |
| `chrome.scripting` | All features (Manifest V3, `executeScript`, `insertCSS`, etc.) |
| `chrome.webRequest` | All features ⚠️ conflicts with Electron's native `session.webRequest` |

#### Partially Supported

| API | What works | What doesn't |
|---|---|---|
| `chrome.runtime` | `getManifest`, `getURL`, `sendMessage`, `connect`, `reload`, `getPlatformInfo`, `getBackgroundPage`, `onStartup`, `onInstalled`, `onSuspend`, `onConnect`, `onMessage` | `chrome.runtime.openOptionsPage` and others are missing |
| `chrome.extension` | `getURL`, `getBackgroundPage`, `lastError` | Most other methods |
| `chrome.tabs` | `sendMessage`, `reload`, `executeScript`, `query` (partial: `url`, `title`, `audible`, `active`, `muted`), `update` (partial: `url`, `muted`) | `create`, `remove`, `move`, `highlight`, `captureVisibleTab`, `onCreated`, `onUpdated`, `onActivated` — **not natively supported** (tab ID `-1` also not supported) |
| `chrome.storage` | `chrome.storage.local` | `chrome.storage.sync`, `chrome.storage.managed` |
| `chrome.management` | `getAll`, `get`, `getSelf`, `getPermissionWarnings*`, `onEnabled`, `onDisabled` | No `setEnabled`, `uninstall`, etc. |

#### Not Supported (Natively)

| API | Alternative |
|---|---|
| `chrome.browserAction` / `chrome.action` | Must build custom UI or use `electron-chrome-extensions` |
| `chrome.pageAction` | Same as above |
| `chrome.contextMenus` | Use Electron's native `Menu` API |
| `chrome.notifications` | Use Electron's native `Notification` API or Web `Notification` |
| `chrome.bookmarks` | Must build custom implementation (SQLite / JSON) |
| `chrome.history` | Must build custom implementation (already done via `better-sqlite3`) |
| `chrome.cookies` | Use Electron's `session.cookies` API |
| `chrome.downloads` | Use Electron's `session.downloadURL` / `will-download` event |
| `chrome.declarativeNetRequest` | Not explicitly supported; use `session.webRequest` instead |
| `chrome.i18n` | Partially via Chromium internals |
| `chrome.alarms` | Must implement manually |
| `chrome.identity` | Not supported (no Google auth services in Electron) |
| `chrome.gcm` / `chrome.pushMessaging` | Not supported (no GCM in Electron builds) |

---

## 2. What Needs to Be Built for pure-browser

Since pure-browser is keyboard-centric with no permanent toolbar, extension integration
requires a custom approach.

### 2.1 Extension Lifecycle Management

| Feature | Description | Priority |
|---|---|---|
| **Load/unload extensions** | Scan a directory, call `loadExtension`, persist preference list | 🔴 High |
| **Extension persistence** | Re-load stored extensions on app launch | 🔴 High |
| **Extension settings UI** | List installed extensions, enable/disable/remove via keyboard menu | 🟡 Medium |
| **CRX unpacking** | Download + extract `.crx` → unpacked directory | 🟢 Low |

### 2.2 Extension UI (Popup, Action Icons)

| Feature | Description | Priority |
|---|---|---|
| **Extension list overlay** | Floating menu (e.g. `Cmd+Shift+E`) showing installed extensions with icons | 🔴 High |
| **Popup rendering** | Open extension popup HTML in a `BrowserWindow` or `WebContentsView`, positioned near the overlay | 🔴 High |
| **Badge text/color** | Read `browserAction.setBadgeText` and render in the extension list | 🟡 Medium |
| **Page action** | Show page-specific extension actions in the omnibar or a dedicated overlay | 🟢 Low |

### 2.3 Tab/Window Bridge

Electron doesn't natively map `WebContentsView` instances to Chrome's tab model. Extensions
that call `chrome.tabs.create`, `chrome.tabs.query`, etc. need a bridge layer.

| Feature | Description | Priority |
|---|---|---|
| **Tab ID mapping** | Map each `WebContentsView` to a numeric tab ID for the extension API | 🔴 High |
| **`chrome.tabs.create`** | Route to pure-browser's tab-creation logic | 🔴 High |
| **`chrome.tabs.query`** | Return list of open tabs with `url`, `title`, `active` | 🔴 High |
| **`chrome.tabs.remove`** | Route to pure-browser's tab-closing logic | 🟡 Medium |
| **`chrome.tabs.onUpdated`** | Emit events when URL/title change | 🟡 Medium |
| **`chrome.windows.create`** | Route to pure-browser's window-creation logic | 🟢 Low |

### 2.4 Content Script Support

Content scripts are already supported natively by Electron. However:

| Feature | Description | Priority |
|---|---|---|
| **`content_scripts` in manifest** | Works out-of-the-box via `loadExtension` | ✅ Done |
| **`chrome.scripting.executeScript`** | Works natively (Electron supports `chrome.scripting`) | ✅ Done |
| **Isolated worlds** | Supported via Chromium's content script isolation | ✅ Done |

### 2.5 Native Feature Alternatives

Instead of relying on extensions for common browser features, pure-browser can implement
them natively for better performance and reliability.

| Feature | Extension approach | Native approach |
|---|---|---|
| **Ad blocking** | Load uBlock Origin extension | Use `@cliqz/adblocker-electron` + EasyList |
| **Dark mode** | Load Dark Reader extension | Inject CSS via `webContents.insertCSS()` or a preload script |
| **Userscripts** | Load Tampermonkey extension | Custom userscript engine using `webContents.executeJavaScript()` |
| **Password manager** | Load Bitwarden extension | Native IPC + local vault (complex) |
| **Cookie management** | Extension-based | `session.cookies` API |
| **HTTPS enforcement** | HTTPS Everywhere extension | `session.webRequest.onBeforeRequest` redirect |

---

## 3. Libraries & Projects

### 3.1 `electron-chrome-extensions`

> **The most important library for extension support in Electron browsers.**

| | |
|---|---|
| **npm** | `electron-chrome-extensions` |
| **GitHub** | [samuelmaddock/electron-chrome-extensions](https://github.com/nicemoodboardx/nicemoodboard) |
| **What it does** | Implements `chrome.tabs`, `chrome.windows`, `chrome.browserAction`, `chrome.contextMenus`, and many other APIs on top of Electron's base support |

**Key features:**
- Custom `createTab`, `selectTab`, `removeTab` handlers — fits pure-browser's custom tab model
- `<browser-action-list>` custom element for rendering extension action icons
- `browser-action-popup-created` event for opening popups
- Supports both Manifest V2 and experimental V3

**Integration sketch:**
```js
import { ElectronChromeExtensions } from 'electron-chrome-extensions';

const extensions = new ElectronChromeExtensions({
  session: session.defaultSession,
  createTab(details) {
    // Hook into pure-browser's tab creation
    const view = createNewTab(details.url);
    return [view.webContents, view.window];
  },
  selectTab(webContents, window) {
    // Hook into pure-browser's tab switching
    switchToTab(webContents);
  },
  removeTab(webContents, window) {
    // Hook into pure-browser's tab closing
    closeTab(webContents);
  },
});
```

**Caveats:**
- `chrome.webRequest` listeners won't fire if Electron's native `session.webRequest` is also in use
- No incognito / non-persistent session support
- Manifest V3 service workers — experimental (improving with Electron 35+)

---

### 3.2 `@cliqz/adblocker-electron`

| | |
|---|---|
| **npm** | `@cliqz/adblocker-electron` |
| **What it does** | High-performance ad/tracker blocking using EasyList, EasyPrivacy, and uBlock-format filter lists |

```js
import { ElectronBlocker } from '@cliqz/adblocker-electron';

const blocker = await ElectronBlocker.fromPrebuiltAdsAndTracking();
blocker.enableBlockingInSession(session.defaultSession);
```

- Works with `session.webRequest` — no extension needed
- Supports cosmetic filtering (hiding elements via CSS)
- Very fast (compiled filter engine, Rust-based core)

---

### 3.3 `electron-browser-shell`

| | |
|---|---|
| **GitHub** | [nicemoodboardx/nicemoodboard](https://github.com/nicemoodboardx/nicemoodboard) |
| **What it does** | Minimal, tabbed Electron browser that serves as a testbed for `electron-chrome-extensions` |

**Useful as a reference for:**
- Tab management with extension support
- Popup rendering for `browserAction`
- Extension loading and persistence patterns

---

### 3.4 Other Reference Projects

| Project | Focus | Notes |
|---|---|---|
| **[nicemoodboardx/nicemoodboard](https://github.com/nicemoodboardx/nicemoodboard)** (Lulumi) | Lightweight browser | Web Extensions API support |
| **[nicemoodboardx/nicemoodboard](https://github.com/nicemoodboardx/nicemoodboard)** (Wexond) | Modern browser | Partial Chrome extension support |
| **[nicemoodboardx/nicemoodboard](https://github.com/nicemoodboardx/nicemoodboard)** (Min) | Minimal browser | Built-in ad blocking, no full extension support |
| **[nicemoodboardx/nicemoodboard](https://github.com/nicemoodboardx/nicemoodboard)** (electron-as-browser) | Browser helper lib | Navigation UI, tab management utilities |

---

### 3.5 `electron-devtools-installer`

| | |
|---|---|
| **npm** | `electron-devtools-installer` |
| **What it does** | Simplifies loading DevTools extensions (React, Vue, Redux, etc.) |

Not directly related to web extensions for end-users, but useful for developer experience.

---

## 4. Manifest V3 Status in Electron

| Feature | Status (Electron 34) | Expected (Electron 35+) |
|---|---|---|
| `host_permissions` | ✅ Supported | ✅ |
| `content_scripts` | ✅ Supported | ✅ |
| Service Worker background | ⚠️ Partial | ✅ Service Worker Preload Scripts |
| `chrome.scripting` | ✅ Supported | ✅ |
| `chrome.action` (MV3 `browserAction`) | ❌ Not natively | Via `electron-chrome-extensions` |
| `declarativeNetRequest` | ❌ Not supported | Unclear roadmap |
| `chrome.offscreen` | ❌ | Unknown |
| `chrome.sidePanel` | ❌ | Unknown |

---

## 5. Recommended Implementation Strategy

### Phase 1 — Native Features (No extension engine)
1. **Ad blocking** via `@cliqz/adblocker-electron`
2. **Dark mode** via CSS injection (`webContents.insertCSS`)
3. **Userscripts** via `webContents.executeJavaScript` / preload scripts
4. **HTTPS upgrade** via `session.webRequest.onBeforeRequest`

### Phase 2 — Basic Extension Loading
1. Install `electron-chrome-extensions`
2. Implement tab ID ↔ `WebContentsView` mapping
3. Wire `createTab`, `selectTab`, `removeTab` handlers
4. Build extension list overlay (`Cmd+Shift+E`)
5. Build popup rendering (small `BrowserWindow` anchored to overlay)

### Phase 3 — Extension Ecosystem
1. CRX download + unpack pipeline
2. Extension persistence across launches
3. Extension settings / permissions UI
4. Badge rendering in the extension list
5. Context menu items from extensions (`chrome.contextMenus`)

### Phase 4 — Advanced
1. Per-site extension permissions
2. Extension update mechanism
3. Manifest V3 service worker debugging
4. Support for complex extensions (password managers, etc.)

---

## 6. Key Risks & Considerations

| Risk | Mitigation |
|---|---|
| **API gaps** — complex extensions will break | Prioritize simple extensions (ad blockers, dark mode, translators). Provide fallback error messages. |
| **`webRequest` conflict** — Electron's native `webRequest` blocks extension `webRequest` listeners | Use `electron-chrome-extensions`'s session handling, or dedicate a separate session for extensions that need `webRequest` |
| **No native extension UI** — pure-browser has no toolbar | Design a keyboard-driven extension overlay (aligns with the project's philosophy) |
| **Manifest V3 instability** — service worker support is still maturing | Pin Electron version, test extensions individually, prefer MV2 where possible for now |
| **Performance** — loading many extensions adds overhead | Lazy-load extensions, profile startup time, consider native alternatives for critical features |
