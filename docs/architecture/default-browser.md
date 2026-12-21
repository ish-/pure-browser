# Default browser and links from other apps

Sygn as the system's default browser (browser://settings → General → Default browser), the app bundle that makes it possible in development (`scripts/start.ts`), and the links and HTML files other apps hand Sygn (`src/main/defaultBrowser.ts`). macOS only.

## Why a bundle of our own

macOS hands a link to an app by its bundle id, and only to an app whose `Info.plist` claims the scheme (`CFBundleURLTypes`); `LSSetDefaultHandlerForURLScheme` makes no app the handler of a scheme it does not claim. `electron .` runs inside `node_modules/electron/dist/Electron.app`, which claims none, and whose bundle id, `com.github.Electron`, is shared by every unpackaged Electron app on the machine. On the machine of 2026-12-21 there were three, and Launch Services resolved the id to DaVinci Resolve's copy (Electron 8), not ours (measured with `NSWorkspace URLForApplicationWithBundleIdentifier`).

## dist/Sygn.app (`scripts/start.ts`)

On macOS `npm start` runs `dist/Sygn.app`, made by the script when it is missing or when Electron's version or `LAYOUT` in the script changes (`Contents/sygn-bundle.json`); delete it to make it again. Elsewhere `npm start` runs `electron .` as before.
- A clone of `Electron.app` (`cp -c`: APFS clones take no space) with its `Info.plist` changed: `CFBundleIdentifier` `app.sygn.dev`, `CFBundleName` and `CFBundleDisplayName` Sygn (the menu bar, the Dock, Finder, macOS's own dialogs), `CFBundleIconFile` `Sygn.icns` (made from `resources/icon.png` with `sips` and `iconutil`), `CFBundleURLTypes` http and https, `CFBundleDocumentTypes` `public.html` and `public.xhtml` as a Viewer (Open With in Finder), and `NODE_ENV=production` added to `LSEnvironment`.
- `Contents/Resources/app` is a link to `../../../..`, this folder. Electron runs the app it finds there instead of its default app: the code in `dist/`, as `electron .` runs it. `app.getAppPath()` is the link's path; `app.name` (`Sygn`, from `package.json`), and so the profile folder, do not change.
- The executable is still `Electron`, and so are its helper apps: `ps` and Activity Monitor say Electron, and `app.isPackaged` stays false. Electron finds its helpers by the executable's name; packagers rename all of them together, which was not needed here.
- The bundle is not signed again. Electron's ad-hoc linker signature does not cover `Info.plist`, and the bundle runs as it is (measured). A signature over the resources could not include the link out of the bundle anyway.
- `lsregister -f` registers it as soon as it is made, so it is listed under System Settings → Default web browser before its first run. Launch Services records it as a web browser: flag `web-browser`, claimed `http:`, `https:`, `public.html`, `public.xhtml` and `com.apple.default-app.web-browser` (measured, with a copy of the bundle).
- Started by `npm start`, it gets the shell's environment: without `NODE_ENV` the overlay loads the dev server, as before. Started by macOS (a link while Sygn is not running, Finder, the Dock), it gets `LSEnvironment`: the overlay loads `dist/renderer`, which must have been built (measured).
- Permissions macOS gave Electron.app (camera, microphone, screen recording) are asked again for Sygn.app, since macOS keeps them by bundle id (not tested).
- One Sygn.app per machine: `npm start` in another checkout makes a second one with the same bundle id, and macOS picks one of them (not tested).
- Launch Services does not resolve a bundle id to an app in a temporary folder (bundle flag `in-temp-dir`): `open -b app.sygn.dev` failed for a copy in the scratch folder (measured). Open such a copy by its path (`open -a <path>`).
- One process per profile still holds. An instance started with `electron .` holds the profile's lock under Electron.app; a link then launches Sygn.app, which exits at once (`requestSingleInstanceLock` in `main.ts`), and the link is lost while the running instance opens an empty window (read from the code; not tested). Start Sygn with `npm start` only.

## The Default browser row

`default-browser:status` answers a `DefaultBrowserStatus`:
- `unavailable`, the reason shown in the row with no button: not macOS, or the running bundle's `Info.plist` does not claim both http and https. It is read once with `plutil -extract CFBundleURLTypes json`, which reads both the XML and the binary format.
- `current`: `app.getApplicationNameForProtocol('https://example.com')` without `.app` (the bundle's name as Finder shows it: `Arc.app` while Finder shows all extensions, measured).
- `isDefault`: `app.isDefaultProtocolClient` for both http and https. Electron compares the bundle id of the scheme's handler with ours.

Make default sends `default-browser:make`, which calls `app.setAsDefaultProtocolClient('http')` and `('https')`. Electron calls `LSSetDefaultHandlerForURLScheme` with the bundle id. macOS is expected to ask the user to confirm, and the call to return before they answer. So the page asks for the status again every second, for a minute at most, until Sygn is the default, and again whenever the page gets focus. Not tested, because clicking it would change the default browser of the machine it was tried on: the confirmation itself, when the call returns, whether macOS asks once or once for each scheme, and whether it also gives Sygn `public.html`, which the browser macOS had as default (Arc) also held.

## Links and files from other apps

`receiveFromOtherApps()` runs at the top of `main.ts`, before `ready`, because an app that launches Sygn hands its link over before then:
- `open-url`: http and https links (only those reach Sygn.app; anything else is dropped);
- `open-file`: an HTML file opened with Sygn from Finder or dropped on its Dock icon, through `droppedItems`.

They wait until `openFromOtherApps(openFromOtherApp)`, called after the session is restored. `openFromOtherApp` (`main.ts`) uses the window last in front (`windowFocusOrder`): it closes the overlay and calls `TabManager.openFilesAndLinks`, as for a drop, so links come to the front at once and files once they load (see [downloads-and-files.md](downloads-and-files.md#local-files-srcmainlocalfilests)). It then restores the window if it is minimized, shows it and focuses the app. With no window open, a window of their own holds only them (`createWindowWithUrls`). When a link launches Sygn, a restored session's front window takes it; when startup restores no window ('home', 'blank', or nothing saved), the link's own window is the only one, with no home page beside it.

Measured with a copy of Sygn.app, opened by path with `open -g -a`:
- with Sygn running, a link opens right after the current tab, in front, and an HTML file opens the same way;
- with every window closed, a link opens one window that holds only the link, and no second window comes from `activate`;
- a link that launched Sygn on an empty profile opens one window with only the link;
- on a profile with a saved window, the same link opens as a new tab in that window.

`tests/e2e/otherapps.test.ts` emits the two events into the tests' bare Electron.app, which macOS would never send them to.

Not done: Windows and Linux (the registry and Settings → Default apps; a `.desktop` file and `xdg-settings`), the `file:` scheme, and other file types (PDF, images, SVG).
