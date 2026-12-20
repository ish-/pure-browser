# CSP, user agent and DRM

## CSP and security warnings

`index.html` contains a strict CSP meta tag. `vite.renderer.config.ts` replaces it with a permissive one in dev only, because Vite HMR needs `eval`. Both allow `img-src data:` and nothing remote: tab icons reach the switcher as data URLs that `src/main/favicon.ts` fetches through the tab's session on `page-favicon-updated` and shrinks to 32px (an `.ico` is cut to one image); extension icons come over `crx://`, which the library registers with `bypassCSP`. Header-based CSP was tried and then replaced with the meta tag (commits `c037982` → `06b2525` → `40cd214`). `ELECTRON_DISABLE_SECURITY_WARNINGS` is set on purpose in `main.ts`, because tabs load arbitrary sites.

## User agent and DRM

`src/main/userAgent.ts` sets `app.userAgentFallback` to Chrome's own string: no `Sygn/…` or `Electron/…` token, version reduced to `<major>.0.0.0`. With Electron's default, open.spotify.com serves its "Open App" page, where a click on a track only reloads the page with `?go=1&fallback=getapp`. Stock Electron has no Widevine CDM (`requestMediaKeySystemAccess('com.widevine.alpha')` → `NotSupportedError`), so DRM sites (Spotify, Netflix) still do not play; that needs castLabs' ECS build of Electron.

Chromium tells the browser nothing when a key system is refused (no permission request, no console message), and players such as Spotify's just leave Play disabled. So `src/preload/drmNotice.ts` replaces `Navigator.prototype.requestMediaKeySystemAccess` in the main world (`contextBridge.executeInMainWorld`) with a Proxy that returns Chromium's own promise and only watches it; the visible difference is `toString()` without the name. On a `NotSupportedError` for anything but Clear Key it asks `drm:unavailable` (`src/main/drmNotice.ts`), which allows one notice per site per run, and the page then shows a toast in a closed shadow root. Spotify probes at page load, so the toast comes before any click on Play.
