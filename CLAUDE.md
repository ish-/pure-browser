# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository. It holds what every task needs; the details are in `docs/` (map below).

## What this is

Sygn is a keyboard-first browser with no tab bar or address bar, built on Electron 45, SolidJS and Tailwind 3. All browser UI (omnibar, tab switcher, history, extensions) lives in transparent overlays that appear on a hotkey and disappear after the action; a thin title bar strip is optional. Principles: [docs/CONCEPT.md](docs/CONCEPT.md). Keep injection into web pages minimal.

## Commands

No test runner, no linter. Typecheck with `npx tsc --noEmit`: the Vite build strips types without checking them.

- `npm run dev`: main and preload built once, the renderer on the Vite dev server with HMR, then Electron. Main and preload are not watched: after editing `src/main/**` or `src/preload/**`, rebuild that target (`npm run build:main`, `npm run build:preload`) and restart Electron.
- `npm run build`, then `NODE_ENV=production npm start` to run the built renderer (without `NODE_ENV` it still loads `localhost:5173`).

Read the [gotchas](docs/DEVELOPER_GUIDE.md#gotchas) before running anything. The ones that bite hardest:
- **Never run `killall Electron`**: the editor and agent host is an Electron app too. Stop only the PID you started.
- One process per profile: with an instance already running on the profile, `npm start` exits at once and the old instance opens a window. Test with `--user-data-dir=<dir>` ([testing](docs/DEVELOPER_GUIDE.md#testing-in-a-separate-instance)).
- A Node builtin that `vite.main.config.ts` does not list is bundled as an empty module: import it as `node:…`.

## Architecture in brief

Three Vite targets: main (`src/main`), preloads (`src/preload`) and the renderer (`src/renderer`, SolidJS); `src/shared` is used by all three.

- A window is a frameless `BrowserWindow`, one overlay `WebContentsView` (`uiView`, the renderer's `App`) and one `WebContentsView` per tab, run by a `TabManager` (`windowManagers` in `main.ts`). The window's own webContents lies under every view and holds the title bar strip. [window.md](docs/architecture/window.md)
- All `ipcMain` handlers are in `main.ts` and find their window's manager through `BrowserWindow.fromWebContents(event.sender)`. `window.browserAPI` in `src/preload/preload-ui.ts` is the only bridge: a new IPC call changes the handler, the bridge object and its `Window.browserAPI` type.
- Hotkeys are Application Menu accelerators of the command registry `src/shared/commands.ts`; what each command does is `HANDLERS` in `src/main/commands.ts`. [commands.md](docs/architecture/commands.md)
- `browser://` pages are real tabs that load the renderer with a hash and the `preload-ui` preload. [overlay.md](docs/architecture/overlay.md#internal-browser-pages)
- Chrome extensions run through `electron-chrome-extensions` and `electron-chrome-web-store`. [EXTENSIONS.md](docs/EXTENSIONS.md)

## Rules that break silently

- A tab added or removed updates both `openOrder` and `switchHistory`. [tabs.md](docs/architecture/tabs.md#orderings)
- Move within a tab's history with `goBack`, `goForward` or `goToHistoryIndex`, never with `loadURL`. [tabs.md](docs/architecture/tabs.md#back-and-forward)
- Code that walks tabs writes `tab.view?.webContents?.`: a tab may have no view, and inside `destroyed` `view.webContents` is `undefined`.
- Reorder views with `addChildView`, never by removing and adding them again. [window.md](docs/architecture/window.md#z-order-and-visibility)
- No always-on `session.webRequest` listener: any listener disables `chrome.webRequest` and `declarativeNetRequest` for all extensions. [EXTENSIONS.md](docs/EXTENSIONS.md#request-blocking-ad-blockers)
- JSON files in `userData` are written with `writeFileAtomic`, never `writeFileSync`. [persistence.md](docs/architecture/persistence.md)
- Setting defaults live in `DEFAULT_SETTINGS` (`main.ts`) and in `Settings.tsx`: change both. [settings-and-search.md](docs/architecture/settings-and-search.md)
- What a tab preload draws into a page is built with `h` / `closedShadow`, never from HTML strings (pages' Trusted Types). [preloads.md](docs/architecture/preloads.md)
- An engine run in a page through `toString()` (find in page, Go to Heading, the element probe) references nothing outside its own body. [overlay.md](docs/architecture/overlay.md#find-in-page-srcmainfindinpagets)

## Docs

| Topic | Doc |
|---|---|
| Principles | [CONCEPT.md](docs/CONCEPT.md) |
| Build, run, test, code conventions, commits | [DEVELOPER_GUIDE.md](docs/DEVELOPER_GUIDE.md) |
| Window: views, z-order, bounds, page border, focus, IPC routing | [window.md](docs/architecture/window.md) |
| Title bar strip: buttons, colours, auto-hide | [title-bar.md](docs/architecture/title-bar.md) |
| Command registry, menu, hotkeys, key bindings | [commands.md](docs/architecture/commands.md) |
| Notices (toasts) and the ⌥ link hint | [notices-and-link-hint.md](docs/architecture/notices-and-link-hint.md) |
| Tabs: orderings, history, openers, popups, closing, pinned, kept awake, switcher, pinch zoom | [tabs.md](docs/architecture/tabs.md) |
| Freeze, sleep, archive | [tab-lifecycle.md](docs/architecture/tab-lifecycle.md) |
| Overlay conventions, context menus, `browser://` pages, Quick Open, find in page | [overlay.md](docs/architecture/overlay.md) |
| Preloads: bridge, swipe gesture, background media, Alt+click, file drop | [preloads.md](docs/architecture/preloads.md) |
| Load errors, certificates, crashes, hangs, `beforeunload`, HTTP auth | [errors.md](docs/architecture/errors.md) |
| Task manager | [task-manager.md](docs/architecture/task-manager.md) |
| Files in `userData`, quit work | [persistence.md](docs/architecture/persistence.md) |
| Downloads, local files | [downloads-and-files.md](docs/architecture/downloads-and-files.md) |
| Settings, search engines, suggestions | [settings-and-search.md](docs/architecture/settings-and-search.md) |
| Site permissions, Site Settings, screen sharing | [site-permissions.md](docs/architecture/site-permissions.md) |
| CSP, user agent, DRM | [csp-and-user-agent.md](docs/architecture/csp-and-user-agent.md) |
| Chrome extensions: wiring, updates, site access, gaps, testing recipe | [EXTENSIONS.md](docs/EXTENSIONS.md) |
| Agents over MCP: setup, tools, security, implementation | [AGENT_MCP.md](docs/AGENT_MCP.md) |

## Keeping the docs current

A change of behaviour goes into the doc of its subsystem, in the same commit; a new subsystem gets a file in `docs/architecture/` and a row above. Add to this file only what every task needs. Say what was measured or tested and mark what was not ("not tested", "not verified"), as the docs do.

## Conventions

Commits follow Conventional Commits with `/`-nested scopes (`feat(renderer/TabSwitcher): …`, `fix(main/security): …`). A component is `src/renderer/components/Foo/Foo.tsx` plus `Foo.css` with BEM classes through Tailwind `@apply`; import with the `@/` alias from outside the folder. The rest: [DEVELOPER_GUIDE.md](docs/DEVELOPER_GUIDE.md#conventions), and for overlay UI [overlay.md](docs/architecture/overlay.md#conventions).
