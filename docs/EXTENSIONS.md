# Web Extensions

Status as of 2026-12-16. Chrome extensions are supported: install from the Chrome Web Store,
content scripts, MV3 service workers, `chrome.tabs`/`chrome.windows` wired to our tab model, and
action popups behind a keyboard overlay. Request blocking by filter lists (uBlock Origin Lite) does
not work yet, because of an upstream Electron bug; see [Known gaps](#known-gaps).

Items marked *(unverified)* come from docs, PRs or reading code, not from running them here.

---

## 1. Stack

| Piece | Version | Role |
|---|---|---|
| Electron | 45.8 (Chromium 156) | `session.extensions` loader, native subset of `chrome.*`, MV3 service workers |
| [`electron-chrome-extensions`](https://github.com/samuelmaddock/electron-browser-shell/tree/master/packages/electron-chrome-extensions) | 4.10.0, MIT | `chrome.tabs`, `windows`, `action`, `contextMenus`, `cookies`, `notifications`, `webNavigation`, popups |
| [`electron-chrome-web-store`](https://github.com/samuelmaddock/electron-browser-shell/tree/master/packages/electron-chrome-web-store) | 0.13.0, MIT | "Add to Chrome" on chromewebstore.google.com, unpack to `userData/Extensions/`, load at startup. Its auto-update is off (`autoUpdate: false`): it installed every update unasked and verified no signature; see Updates in §2 |

Why Electron ≥ 45.1: MV3 service workers only receive extension events from 45.1.0
([electron#55154](https://github.com/electron/electron/pull/55154)). Service worker preload
scripts, which the library builds on, arrived in 35 ([electron#44411](https://github.com/electron/electron/pull/44411)).

`electron-chrome-extensions` was GPL-3.0 or a paid Patron license until 2026-10-25, when it
switched to MIT (commit `62d7a6a` in samuelmaddock/electron-browser-shell).

---

## 2. How it is wired

| File | What it does |
|---|---|
| `src/main/extensions.ts` | Creates `ElectronChromeExtensions` and `installChromeWebStore` on `session.defaultSession`. Maps library hooks to `TabManager`. Install confirmation dialog. `crx://` protocol for icons. Exposes `trackTab`, `markActiveTab`, `listExtensions`, `removeExtension`, `getExtensionContextMenuItems`, `openPopupWindow`. |
| `src/main/extensionCommands.ts` | `chrome.commands`: manifest shortcuts as items of the **Extensions** application menu; `_execute_action` opens the popup, other commands go to `commands.onCommand`; fills in `commands.getAll`. See §2 below. |
| `src/main/extensionInstallEvents.ts` | `chrome.runtime.onInstalled`, which Electron never fires: `install` for an extension id not seen before, `update` with `previousVersion` for a new version. Versions seen are kept in `userData/extension-installs.json`. See §2 below. |
| `src/main/extensionLocale.ts` | `__MSG_key__` lookup in an extension's `_locales`, for names and command descriptions. |
| `src/main/installedExtensions.ts` | Backend of `browser://extensions`: details of every installed extension, on/off, uninstall (also used by the overlay), options page, show in folder. Sends `extensions:changed` to internal pages on every load/unload. |
| `src/main/extensionUpdates.ts` | Updates: asks the Web Store's update server, offers newer versions on the page, installs one when asked or by the extension's Auto-update option. State in `userData/extension-updates.json`, packages in `userData/Extension Updates/`. See Updates below. |
| `src/main/crx.ts` | CRX3 verification as Chrome does it (developer and Web Store signatures) and a zip reader that refuses paths outside the target folder. |
| `src/main/extensionPopup.ts` | Action popups as small windows with the browser's title bar strip (see Popups below). |
| `src/main/popupTitleBarPage.ts` | The popups' strip: the extension's icon and name in the `titleBarColor` colours. |
| `src/main/TabManager.ts` | `initTabView` calls `trackTab` for every tab view (internal pages too, so there is always an active tab). `switchToTab` calls `markActiveTab`. `closeTab(id)` clears state before closing the view. `openTabForExtension`, `switchToTabByWebContentsId`, `closeTabByWebContentsId` serve `chrome.tabs.create/update/remove`. UI mode `'extensions'`. |
| `src/main/main.ts` | Awaits `setupExtensions` before any window is created, so content scripts reach restored tabs. `createWindowWithUrls` serves `chrome.windows.create`. IPC `extensions:list`, `extensions:remove`, `extensions:open-popup`, `show-extensions`, and for the page `extensions:installed`, `set-enabled`, `uninstall`, `open-options`, `show-in-folder`, `updates`, `check-updates`, `install-update`, `set-auto-update`. Menu item **Extensions** on `Cmd+Shift+E`. **Close Tab** (`Cmd/Ctrl+W`) closes a tab in a browser window and closes any other window (popups) outright. |
| `src/main/contextMenu.ts` | Appends `chrome.contextMenus` items to the tab context menu. |
| `src/preload/preload-ui.ts` | Calls `injectBrowserAction()`, which exposes `window.browserAction` (action state, badges, `activate`). Bridge methods `showExtensions`, `extensionsList`, `extensionsOpenPopup`, `extensionsRemove`; for the page `extensionsInstalled`, `extensionsSetEnabled`, `extensionsUninstall`, `extensionsUpdate`, `extensionsOpenOptions`, `extensionsShowInFolder`, `onExtensionsChanged`. |
| `src/preload/preload-extension-compat.ts` | Session preload for service workers and `chrome-extension://` pages: aliases `browser` to the patched `chrome`, forwards `runtime.lastError`, and makes `runtime.onInstalled` an event of the library's router (see §4). |
| `src/renderer/components/Extensions/` | The overlay. |
| `src/renderer/components/ExtensionsPage/` | The `browser://extensions` page. |

Things to know when changing this code:

- **Tab ID = `webContents.id`.** The library keeps its own tab store keyed by `WebContents`.
- **Echo guard.** The library calls our `selectTab` hook whenever its active tab changes, including
  when we told it. `extensions.ts` ignores the hook while it is inside its own `addTab`/`selectTab`
  call (`syncDepth`).
- **Closing.** The library listens for `destroyed` on tabs and then calls our `removeTab` hook.
  `closeTab` removes the tab from our maps first, so that second call finds nothing.
- **Lazy tabs are invisible.** A restored tab has no `WebContents` until first shown, so
  `chrome.tabs.query` does not see it.
- **Popups** are our own child `BrowserWindow`s (`extensionPopup.ts`), not the library's frameless
  `PopupView`. They are frameless, like browser windows, with a 28 px strip in the title bar's
  colours (setting `titleBarColor`; "Match page" takes the popup page's own colour): traffic lights
  on macOS, a close button elsewhere, and the extension's icon and name, which is also the window's
  title. The page is a `WebContentsView` below the strip. They can be dragged by the strip, take the
  page's preferred size (clamped to Chrome's 25–800 × 25–600) and close with `Cmd/Ctrl+W`, the close
  button or the page's `window.close()`. Unlike Chrome they stay open on blur. One window per
  extension; activating it again brings it forward.
  - Overlay `Enter` → `extensionsOpenPopup` → `openPopupWindow`, which accepts only a page of that
    same extension, then opens the window below the palette's top-left corner.
  - `chrome.action.openPopup()` from an extension still makes the library create its `PopupView`.
    The `browser-action-popup-created` handler makes it transparent, takes the URL on `did-navigate`,
    destroys it and opens ours (no anchor, so it lands where the OS puts it). The library then logs
    `ERR_FAILED` for the aborted load; that is expected.
- **Off is a folder.** Electron has no disabled state, only loaded or not. Turning an extension off
  unloads it and moves `userData/Extensions/<id>` to `userData/Disabled Extensions/<id>`; on moves it
  back, loads it and starts its MV3 worker, as the Web Store loader does at startup. The loader reads
  only `Extensions/`, so an extension that is off never runs, not even at startup, and is not
  auto-updated. If the Web Store installs it again while it is off, the fresh copy wins and the old
  one is deleted (`extension-loaded` listener).
- **Keyboard shortcuts (`chrome.commands`).** The library only lists them (`getAll`, with an empty
  shortcut) and never fires `onCommand`. `extensionCommands.ts` reads `commands.*.suggested_key`
  (per platform, `Ctrl` = ⌘ on macOS, `MacCtrl` = Control), and `setupMenu` adds an **Extensions**
  menu with every command, rebuilt on each load/unload. A shortcut is bound only if no menu item of
  ours, no default key of a menu role and no overlay key has it, then first extension wins; the page
  shows who has it otherwise. `_execute_action` opens the popup below the window's top-right corner
  (or fires `action.onClicked`), and the same keys on that popup close it. Other commands are sent as
  `commands.onCommand(name, tab)` through the library's internal `ctx.router.sendEvent`, which wakes a
  stopped worker. That and `api.commands.commandMap` (for `getAll`) are not public API; they are
  checked when used, and a library update that changes them stops the commands with a logged error.
  Shortcuts are app-local menu accelerators, so `global: true` is ignored, and there is no UI to
  change them.
- **`runtime.onInstalled`.** Electron adds extensions without Chromium's install step, so the
  native event never fires (nor does `onStartup`). `extensionInstallEvents.ts` compares each loaded
  extension with `extension-installs.json` (id → version): an unknown id gets
  `{ reason: 'install' }`, another version `{ reason: 'update', previousVersion }`; turning an
  extension off and on gets nothing, as in Chrome. An extension whose folder is gone 5 s after it
  unloads (uninstalled) is forgotten, so installing it again is an install. The event is sent through
  the library's internal `ctx.router.sendEvent` once the extension has a listener in the router
  (`router.listeners`, polled for up to 15 s after the load). `preload-extension-compat.ts` gives it
  one: on the library's copy of `chrome.runtime` it replaces `onInstalled` with an event that
  subscribes through `crx-add-listener`, as the library's own events do. The native event gets no
  listeners, so it cannot be delivered twice if Electron starts firing it. The first run without the
  file records what is installed and fires nothing (see §4).
- **Packaging.** Both packages are `external` in `vite.main.config.ts`. They locate their session
  preload scripts with `require.resolve`, so `node_modules` must ship with the app *(unverified: the
  app is not packaged yet)*.

### Updates (`extensionUpdates.ts`, `crx.ts`)

An update is offered, not installed. A hijacked developer account or a sold extension reaches its
users through an update signed correctly, so no signature check stops it; time and a look at what
the update asks for do.

- **Check.** 30 s after startup, then whenever 5 h have passed (a 30-min timer looks, since timers
  stop while the Mac sleeps), and from **Check for updates**. One POST to
  `update.googleapis.com/service/update2/json` for every extension with the Web Store's
  `update_url`, loaded from `Extensions/` or off in `Disabled Extensions/`, sent without `version`
  (the server then always answers with its newest version). Through Node's `fetch`, as the library
  did, not the session, which extensions can observe and block. Extensions that are off are asked
  about for Google's verdicts only: they are offered no update.
- **Offer.** A newer version is downloaded at once into `Extension Updates/<id>_<version>.crx` and
  checked: size and `hash_sha256` from the server's answer, then every CRX3 proof (RSA and ECDSA)
  over the signed data and the archive, the developer's key (its hash is the ID) and the Web Store's
  publisher key (`kPublisherKeyHash` of Chromium's `crx_verifier.cc`) both required. Its
  `manifest.json` must carry the offered version, and is compared with the installed one: new
  `permissions`, `optional_permissions`, `host_permissions`, `optional_host_permissions`, content
  script `matches` and `externally_connectable` matches are listed as what the update adds. The date
  a version was first offered is kept; it restarts when the offered version changes.
- **Install.** **Update to X** on the card, or Auto-update (below). The package is verified again,
  unzipped into `Extension Updates/`, `manifest.key` set to the developer key (as the library does,
  so the unpacked extension keeps its ID), moved to `Extensions/<id>/<version>_0`, the old version
  unloaded, the new one loaded with its MV3 worker started (`loadAndStart`), the old folder deleted.
  If the new one fails to load, the old one is loaded again. `withExtensionLock` keeps the on/off
  switch away meanwhile. `extensionInstallEvents.ts` then sends `runtime.onInstalled` `update`.
- **Auto-update**, per extension, off by default: at a check, an offer installs itself when the
  store still offers that same version and first offered it at least `extensionsMinimumReleaseAge`
  days ago (browser://settings → Privacy & Security, default 10, 0–365), unless it adds anything or
  Google flags the extension. An extension that ships every day therefore never updates by itself.
- **Google's verdicts** (`applyVerdicts`). The same answer carries Omaha attributes, acted on as
  Chrome does (`chrome/browser/extensions/omaha_attributes_handler.cc`, `ExtensionRegistrar`'s
  `OnBlocklistStateAdded` / `OnGreylistStateAdded` / `…Removed`):
  - `_malware` turns the extension off, and `extensions:set-enabled` refuses to turn it on while the
    verdict stands (`assertMayEnable`; the page greys the switch out). An extension the user had
    turned off stays off and is locked the same way.
  - `_policy_violation`, `_potentially_uws`: a verdict not acted on yet turns the extension off once,
    and all current ones count as acted on (`actedOn`, Chrome's acknowledged states). The user may
    turn it on again, and the same verdicts leave it alone; once none is left they are forgotten, so a
    later one turns it off again.
  - What was turned off (`turnedOff`) comes back on when Google drops every verdict that held it,
    unless the user switched it meanwhile (`extensionSwitchedByUser` clears the record).
  - `error-unknownApplication` (an ID the store does not know) is only shown on the card.
- **Title bar.** While an update is ready or an extension is flagged (malware, or off because of
  Google), the strip shows a button left of Search Tabs (`setExtensionNotice` in
  `windowControls.ts`, action `extension-notice`): an arrow with a blue dot, or a shield with a red
  dot when Google flagged something; its tooltip counts both. It opens `browser://extensions`,
  which lists those extensions first.

### The overlay (`Cmd+Shift+E`)

Type to filter, `↑/↓` to select, `Enter` to activate (opens the popup or fires
`chrome.action.onClicked`), `⌘⌫` (Shift+Delete outside macOS) twice to uninstall, `Esc` to
close. The last two rows open `browser://extensions` and the Chrome Web Store in a tab. Extensions without an action are listed
but inert; extensions that are off are not listed.

### The page (`browser://extensions`)

Opened from the overlay's **Manage extensions…** row, the palette command **Manage Extensions**, or
by typing the URL. One card per installed extension, on or off: icon, name, version, description,
an on/off switch, **Details** (ID with a copy button, version and manifest version, site access,
permissions, homepage, Web Store link, folder with **Show in Finder**), **Options** (the
`options_ui`/`options_page` in a new tab, only while on) and **Remove** (click twice). An offered
update shows under the description ("Version X available since …", what it adds, "Installs by
itself on …" with Auto-update on) with **Update to X** in the actions; Google's verdicts show in red,
with what was done about them. Extensions with an update or a verdict come first, the rest by name.
Each card has an **Auto-update after N days** checkbox. The header has a search box, **Check for
updates** (extensions that are on; installs nothing but what Auto-update allows) and a link to the
Web Store. The list follows installs, removals and updates live.

---

## 3. Verified behaviour

Tested 2026-12-16 and 2026-12-17 on Electron 45.8.0, macOS, built app, isolated profile (see §6).

| Check | Result |
|---|---|
| Install Dark Reader 4.9.135 (MV3) from the Web Store | ✅ |
| Extensions reload on restart before tabs restore | ✅ |
| Content scripts in pages (isolated world) | ✅ Dark Reader darkens gnu.org. On example.com it reports "Dark theme detected" and skips, which is correct in dark mode. |
| `runtime.sendMessage` content script → SW, `sender.tab` filled | ✅ |
| `tabs.sendMessage` SW → content script (plain, `frameId`, `documentId`) | ✅ |
| `chrome.tabs.query` | ✅ returns our tabs with the correct `active` |
| `chrome.tabs.create` / `update({active})` / `remove` | ✅ go through `TabManager`. `openOrder`, MRU and `session.json` stay consistent. |
| Overlay lists the extension with its `crx://` icon (CSP does not block it) | ✅ |
| `Enter` → action popup at the palette position, overlay hidden | ✅ framed window, title "Dark Reader settings", 28 px native title bar, movable, sized to the page (276 × 580 content) |
| `chrome.action.openPopup()` from the SW | ✅ library popup replaced by ours, no other window left over |
| Close Tab menu item with the popup focused | ✅ closes the popup only; main window and its tabs untouched |
| Overlay → **Manage extensions…** | ✅ opens `browser://extensions` in a tab, overlay hidden; the palette command reuses that tab |
| Page lists extensions with name, description, icon | ✅ icons as 96 px PNG data URLs; localized name and description |
| Switch off Dark Reader | ✅ unloaded, folder moved to `Disabled Extensions/`, card greyed, open Details stay open |
| Restart with Dark Reader off | ✅ `Loaded 1: uBlock Origin Lite`; the page lists Dark Reader as off |
| Switch it on again | ✅ folder back in `Extensions/`, service worker running |
| **Options** of Dark Reader | ✅ opens its `options_ui` page (`ui/popup/index.html`) in a tab |
| **Check for updates** (library's updater, before 2026-12-19) | ✅ "No updates found" in about 1 s (Dark Reader 4.9.135, uBOL 2026.1214.1444) |
| CRX3 check of uBOL 2026.1218.1630 from the store (2026-12-19, `crx.ts` run in Node) | ✅ developer and Web Store proofs verify, 18 ms; ❌ refused: wrong ID, one byte flipped in the archive or the header, a truncated file, a CRX signed by its developer only ("lacks the Chrome Web Store's signature") |
| Zip reader on the same archive | ✅ 940 files, byte for byte as adm-zip unpacks them; ❌ refused: an entry `../evil.txt`, nothing written outside |
| uBOL installed as 2026.1201.1 without `scripting`, **Check for updates** (built app) | ✅ 2026.1218.1630 offered, package staged and verified, "Asks for more: scripting", no auto date although Auto-update is on |
| **Update to 2026.1218.1630** clicked | ✅ new version loaded from `2026.1218.1630_0` with `key`, worker running, old folder and staged package deleted, `extension-installs.json` at the new version (uBOL has no `onInstalled` listener, so nothing was sent) |
| Same, with `scripting` kept, Auto-update on, wait 10 days | ✅ offered, "Installs by itself on 29 Dec", not installed |
| Wait set to 0, check | ✅ installed by itself (`Auto-updated … to 2026.1218.1630`) |
| Update server, unknown ID | ✅ answers `"status":"error-unknownApplication"` (curl) |
| Title bar with uBOL's update offered (2026-12-19) | ✅ arrow with a blue dot, "1 extension update available"; clicked on `browser://home`, it switched to the open `browser://extensions` tab; uBOL listed above Dark Reader |
| Verdicts, the server's answer edited in main's `fetch` (Dark Reader 4.9.135) | ✅ `_malware`: turned off, folder in `Disabled Extensions/`, listed first, switch greyed, turning on refused with "Google marked this extension as malware…", shield with a red dot; withdrawn: on again |
| | ✅ `_policy_violation`: off; turned on by the user; same verdict again: stays on; gone, then `_potentially_uws`: off again; gone: on again |
| | ✅ turned off by the user, then `_malware`: stays off, not recorded as Google's; withdrawn: stays off |
| **Remove** an extension that is off | ✅ second click removes it; both folders gone |
| Web Store install of an extension that is off | ✅ fresh copy loaded, `Disabled Extensions/<id>` deleted, page updated live |
| Extensions menu with Bitwarden 2026.11.1, Raindrop 6.8.7, Dark Reader, uBOL | ✅ every command listed with its localized description; ⇧⌘Y, ⇧⌘L, ⇧⌘9 (Bitwarden), ⇧⌘S, ⌘. (Raindrop), ⌥⇧D, ⌥⇧A (Dark Reader) bound |
| `commands.getAll()` in Bitwarden's worker | ✅ `_execute_action` = "⇧⌘Y", `autofill_login` = "⇧⌘L", `generate_password` = "⇧⌘9", the rest "" |
| Dark Reader "Toggle extension" | ✅ `onCommand('toggle', tab)` with the active tab (example.com) |
| Raindrop "Open Raindrop.io website" with its worker stopped | ✅ worker woken, Raindrop opened app.raindrop.io in a new tab |
| Bitwarden "Open vault popup" | ✅ popup window at the window's top-right corner; the same command on the popup closes it |
| Bitwarden "Autofill the last used login" | ✅ `onCommand('autofill_login', tab)` arrives; the autofill itself not tried (no vault) |
| uBlock Origin Lite 2026.1214 service worker starts | ✅ after the `browser` alias; ❌ before (crash on `browser.commands.onCommand`) |
| uBOL static filter lists block ads | ❌ `adsbygoogle.js`, `analytics.js`, `gpt.js` all load, although `testMatchOutcome` matches rule 5229 of `ublock-filters` |
| DNR session rule added by an extension blocks a request | ✅ while no `session.webRequest` listener exists; ❌ as soon as one is registered (DNT on); ✅ again after it is removed |
| `runtime.onInstalled` before the fix (probe MV3 extension loaded with `loadExtension`) | ❌ neither `onInstalled` nor `onStartup` fired; its listeners were registered and `storage` worked |
| Probe loaded fresh / reloaded as 1.1 / reloaded at the same version | ✅ `{reason:'install'}` 19 ms after its worker started / ✅ `{reason:'update', previousVersion:'1.0'}` / ✅ nothing |
| Probe removed, loaded again 6 s later | ✅ `install` again |
| Raindrop switched off for 6.5 s, then on | ✅ nothing sent, still in the record |
| First run without `extension-installs.json` (4 extensions) | ✅ record written, nothing sent (waited past the 15 s limit) |
| Bitwarden 2026.11.1 as a new install (left out of the record) | ✅ its install handler ran: welcome page opened, `inlineMenuVisibility` = 2 (on field focus), inline menu on the email field of a login form ("Unlock your account to view autofill suggestions", vault locked). Before: the setting absent (= off), no menu on any field |
| Other workers with the replaced event (uBOL, Dark Reader, Raindrop, Bitwarden) | ✅ all running, no new errors; `browser.runtime.onInstalled === chrome.runtime.onInstalled` |
| Web Scrobbler 3.24.0 on a YouTube video (2026-12-20, no Last.fm account) | ✅ its `<all_urls>` content script ran, the YouTube connector loaded (`import()` of a web-accessible file), track and album found through Last.fm from the worker |
| `chrome.permissions` with Web Scrobbler (only `optional_host_permissions`: `http://*/`, `https://*/`) | ❌ `contains` → `false`, so its options page says it was not granted access to all sites; the page's "Click here" (`request`) → `true` at once, no prompt, and the notice goes until restart. Chromium got nothing: `scripting.executeScript` into a tab still fails with "Cannot access contents of the page" |

Not tested: Bitwarden with an unlocked vault (its inline menu was seen only locked, where the password
field shows none: the background asks the page to add the menu and the page's own script does not
keep it, also with Dark Reader off; *unverified* whether Chrome behaves the same), `chrome.windows.create` from an extension, `chrome.contextMenus`
items, `npm run dev` mode, Windows/Linux. The popup's `Cmd+W` was checked by calling the menu item's
`click()` with the popup focused, not by a real keypress, and its frame by window bounds, not by
looking at it. Extension commands were run by clicking their menu items with
`BrowserWindow.getFocusedWindow` stubbed to the browser window (a background app cannot take focus
without stealing it), not by real keypresses; a shortcut lost to a taken key was not seen, since none
of these four collide with ours. On the page, **Copy ID** and **Show in Finder** were not clicked (they would touch the
real clipboard and open Finder). Updates: no real answer with `_malware` or the other attributes was
seen (they are read as Chrome reads them, as booleans or "true", and were tested by editing the
answer), nor a check racing the on/off switch, nor a failed load of a new version (the rollback path).

---

## 4. Known gaps

### Request blocking (ad blockers)

Two Electron problems. Both have open fixes from the library's author, unmerged as of this writing:

1. **Static `declarativeNetRequest` rulesets never load** for extensions added with
   `session.extensions.loadExtension`, because that path skips Chromium's install flow
   ([electron#55729](https://github.com/electron/electron/pull/55729), also fixes
   `runtime.onInstalled`, which we fire ourselves meanwhile, see below). Dynamic and session rules work. uBOL's lists hold about 310k static rules.
   The dynamic-rule cap is far lower, so converting them is not an option.
2. **Any `session.webRequest` listener disables `chrome.webRequest` and DNR for all extensions**
   ([electron#55700](https://github.com/electron/electron/pull/55700), semver-major, backport targets
   45 and 46). The workaround is already in `syncWebRequestHandlers()` (`src/main/main.ts`): DNT/GPC
   headers, third-party cookie stripping and image blocking register their listener only while the
   setting is on. Settings shows a note on those three toggles. A change applies to pages loaded
   afterwards.

Options until #55729 lands:

- wait (uBOL is installable now and will start blocking once the fix ships);
- `@ghostery/adblocker-electron` 2.20 (the renamed `@cliqz/adblocker-electron`) as a built-in
  blocker. It uses `session.webRequest` *(unverified: from memory)*, so it would switch off extension
  request blocking entirely, the same as gap 2;
- a DNR shim in a preload, as some Electron browsers did in 2026 *(unverified)*. That is a large
  piece of work.

Full uBlock Origin (MV2) is no longer offered by the Chrome Web Store *(unverified: third-party
reports)*, and `installChromeWebStore` defaults to `minimumManifestVersion: 3` anyway.

### `browser` namespace

Chromium 156 exposes a native `browser` object separate from `chrome`. `electron-chrome-extensions`
patches only `chrome` and freezes it. Extensions that use `self.browser || self.chrome` saw
`browser.tabs` bypass our tab model, and no `commands`, `contextMenus`, `cookies`, `downloads`,
`notifications`, `privacy`, `topSites`, `webNavigation`, `webRequest` or `windows` at all.
`preload-extension-compat.ts` replaces `browser` with a getter returning the patched `chrome`. Drop it
once the library handles this.

### `chrome.runtime.lastError`

The library builds the patched `chrome.runtime` as a plain `{ ...nativeRuntime }` copy. Chromium sets
`lastError` on the native object while a callback runs, so through the copy it always read
`undefined`: callbacks could not see errors, and every failed callback call (`runtime.sendMessage`,
`tabs.sendMessage` with no receiver, …) was logged as `Unchecked runtime.lastError` even when the
extension checked it. Bitwarden produced three of these on every service-worker start. The promise
form was not affected. `preload-extension-compat.ts` now defines `lastError` on the copy as a getter
forwarding to the native `browser.runtime`, which is the same object as the native `chrome.runtime`
(checked in a content-script world). This relies on our preload running after the library's, which
it does because `setupExtensions` registers it later. Checked 2026-12-17 on a service worker and on a
`chrome-extension://` page.

### `runtime.onInstalled` and `onStartup`

Electron never fires either (checked with a probe extension on Electron 45.8). Extensions do their
first-run setup in `onInstalled`. Bitwarden turns on its inline autofill menu only there: the
setting's default is off, so in Sygn its menu never appeared on login fields, while autofill
by shortcut worked. `extensionInstallEvents.ts` now fires `install` and `update` (§2).

- Extensions installed before this, which were recorded silently on the first run, never get their
  `install`. A late one could reset an extension's settings or open its welcome page. For Bitwarden,
  turn on Settings → Autofill → "Show autofill suggestions on form fields", or remove and install it
  again.
- `onStartup` is still not fired. Chrome sends it at profile start to extensions that registered a
  listener; that would mean waking every worker at startup.
- The event uses the router's internals (`listeners`, `sendEvent`); a library update that changes them
  logs an error and sends nothing.

### Extension errors in the terminal

Electron keeps the default `ExtensionsBrowserClient::ReportError`, which writes every extension error
to stderr with `LOG(ERROR)` (`extensions_browser_client.cc:93`), including `console.error` from
extension contexts. Chrome collects the same errors in chrome://extensions instead *(unverified: from
memory of Chromium's code)*. Bitwarden 2026.11.1 still logs one
`Uncaught (in promise) Error: Could not establish connection. Receiving end does not exist.` per
service-worker start. That is its own bug: `MainBackground` constructs
`InlineMenuFieldQualificationService`, whose constructor sends `getUserPremiumStatus` through
`browser.runtime.sendMessage` without a `catch`, and nothing can receive a message the worker sends
to itself. It is harmless. Since an account was logged in, it also logs
`Uncaught (in promise) Error: Duplicate script ID 'fido2-page-script-registration'` on each start: it
registers its passkey content scripts at every start *(unverified why the previous registration is
still there; perhaps Electron keeps dynamic scripts across restarts where Chrome would not)*.

### Updates

- Outside the title bar strip (setting `showWindowControls`, off by default) nothing tells the user
  that an update waits or that Google turned an extension off.
- Extensions that are off get no update offers; turned on, they are offered at the next check.
- No going back to the previous version: its folder is deleted after the update loads.

### Smaller gaps

- `chrome.sidePanel` does not exist (neither the library nor Electron has it): Raindrop's ⌘. ("Open
  sidebar") reaches the extension but cannot open anything.
- `chrome.permissions` is the library's (`PermissionsAPI`), kept in memory: it starts from the
  manifest's `permissions` and `host_permissions` and leaves out the optional ones, so `contains` is
  `false` for an optional host. With no `requestPermissions` hook, `request` grants anything at once
  without a prompt, until the extension is loaded again (a restart, off/on, an update); `remove` does
  nothing. None of it reaches Chromium, which grants no optional host: `scripting.executeScript`
  stays refused. Extensions that read `contains` show a "not granted" notice (Web Scrobbler).
- Unknown-permission warnings at load (e.g. `fontSettings`, `contextMenus` for Dark Reader) are
  harmless.
- In dev mode internal pages are `http://localhost:5173`, so `<all_urls>` content scripts also run
  in our Home/Settings tabs. In production they are `file://`, which extensions cannot reach without
  `allowFileAccess`.
- No incognito: Electron loads extensions only into persistent sessions.
- Unpacked or local extensions are not exposed in the UI (`allowUnpackedExtensions: false`).

---

## 5. Landscape (December 2026)

- **Electron itself** supports a subset of the APIs and calls full Chrome compatibility a non-goal.
  Maintainers: "V3 Chrome extensions are supported. We just don't support all specific APIs"
  ([electron#49984](https://github.com/electron/electron/issues/49984)). The API moved to
  `session.extensions` in 36 ([electron#45597](https://github.com/electron/electron/pull/45597)).
  Current list: <https://www.electronjs.org/docs/latest/api/extensions>.
- **No new engine.** `electron-chrome-extensions` is still the only maintained library. Everything
  else on npm/GitHub is a fork of it.
- **CEF** (Chrome runtime style) can load extensions via `--load-extension` / `chrome://extensions`,
  but support is described as partial, and projects like OBS keep it disabled. Moving to CEF means a
  C++ rewrite for a similar result.
- **MV2 is gone from Chrome.** Disabled in Chrome 138 (July 2025), and the Web Store removed the
  remaining MV2 items in 2026 *(unverified: both from third-party reports)*.

---

## 6. Testing recipe

Test against an isolated profile, never your real `userData`. Drive the app through CDP:

```sh
NODE_ENV=production node_modules/electron/dist/Electron.app/Contents/MacOS/Electron . \
  --user-data-dir=/tmp/pb-profile --remote-debugging-port=9333 --inspect=9339
```

- `http://127.0.0.1:9333/json/list` lists pages, popups and extension service workers.
  `Runtime.evaluate` on a service worker runs inside the extension: `chrome.tabs.query`,
  `chrome.declarativeNetRequest.*`. Content-script worlds are visible after `Runtime.enable`, as
  isolated contexts named after the extension.
- `9339` is the Node main process. Load app modules relative to the bundle, e.g.
  `require('module').createRequire('<repo>/dist/main/sygn.js')('electron-chrome-web-store').installExtension('<id>')`.
- Menu accelerators need a focused window. To avoid stealing focus, call the bridge from the overlay
  page instead: `window.browserAPI.showExtensions()`. For a handler that reads
  `BrowserWindow.getFocusedWindow()`, `focus()` the window from main and call the menu item's
  `click()` (`Menu.getApplicationMenu()`).
- Stop the instance by its PID. Never run `killall Electron`.

Extension IDs used above: Dark Reader `eimadpbcbfnmbkopoojfekhnkhdbieeh`, uBlock Origin Lite
`ddkjiahejlhfcafbddmgiahcphecmpfh`.

---

## 7. Next steps

1. Ad blocking: wait for electron#55729 / #55700, or decide on a built-in blocker (§4).
2. Implement `requestPermissions` with a dialog, like the install confirmation, keep what was granted
   across restarts and give it back to the library's map on load (see Smaller gaps).
3. A way to change extension shortcuts (Chrome's chrome://extensions/shortcuts), and list them in the
   command palette.
4. Packaging: make sure both libraries' preload files ship.
5. Try password managers (Bitwarden, 1Password) and record the results in §3.
