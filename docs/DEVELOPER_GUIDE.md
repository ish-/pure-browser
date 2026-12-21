# Developer guide

Build, run, test and code conventions. How the app is built: the docs in [architecture/](architecture/), listed in `CLAUDE.md`.

## Commands

There is no linter. Tests: [Unit tests](#unit-tests) and [End-to-end tests](#end-to-end-tests) below.

- `npm run dev`: builds main and preload once, starts the Vite dev server for the renderer (`http://localhost:5173`, with HMR), then launches Electron after `sleep 2`.
- `npm run build`: main → `dist/main/sygn.js` (Vite names it after `name` in `package.json`), preload → `dist/preload/{preload-ui,preload-tab,preload-extension-compat}.js`, renderer → `dist/renderer/`.
- `npm start`: runs `electron .` (the entry is `main` in `package.json`).
- `npm run build:main`, `npm run build:preload`, `npm run build:renderer`: rebuild a single target. `npm run dev:main` and `npm run dev:preload` are `--watch` variants that `npm run dev` does not use.
- `npm test`: `npm run test:unit` (`tests/unit`, a second), then `npm run test:e2e` (builds the app into a temp folder and runs `tests/e2e`, about 25 s). See below.
- Typecheck with `npm run typecheck` (`tsc --noEmit` for `src`, and again for `tests/e2e` and `tests/unit` with their own tsconfigs). Vite/esbuild strips types without checking them, so a passing build does not mean the types are correct.
- `better-sqlite3` 13 is N-API and ships prebuilt binaries, so nothing is rebuilt against Electron on install. Since Electron 42 the `electron` package downloads its binary on the first run of `electron`, not at install.

## Build targets

There are three build targets, each with its own Vite config: `vite.main.config.ts`, `vite.preload.config.ts` and `vite.renderer.config.ts`. Main and preload are CJS library builds with `electron` and `better-sqlite3` marked external; main also keeps `electron-chrome-extensions` and `electron-chrome-web-store` external, because they find their own preload files through `require.resolve`. The renderer build uses `base: './'` so that `loadFile` works.

## Gotchas

- `vite.main.config.ts` externalizes only the Node builtins it lists (`path`, `fs`, `url`, `child_process`, `crypto`, `os`) and `/^node:/`. Any other builtin imported bare (`import * as zlib from 'zlib'`) is bundled as an empty module: the build only warns, and every call fails at run time as `(void 0) is not a function`. Import it as `node:zlib`.
- `npm run dev` does not watch main or preload. After you edit `src/main/**` or `src/preload/**`, rebuild that target and restart Electron. Only renderer changes hot-reload.
- `npm run dev` has the form `a && b && c & sleep 2 && npm run start`. The shell backgrounds the whole build chain, so Electron can start before main and preload finish building and run a stale `dist/`. This comes from reading the shell semantics; it has not been reproduced.
- Dev mode is decided by `process.env.NODE_ENV !== 'production'` in `src/main/main.ts` and `src/main/TabManager.ts`. Vite lib mode leaves that expression unreplaced in `dist/main`. Because of this, `npm run build && npm start` still loads the UI from `localhost:5173`. To run the built renderer, use `NODE_ENV=production npm start`.
- **Never run `killall Electron`** (from `.agents/rules/killall-electron.md`). The editor and agent host is itself an Electron app. Stop only the PID you started.
- To try the app without touching the real profile, pass `--user-data-dir=<dir>` (Electron honours it for `app.getPath('userData')`). Add `--remote-debugging-port` / `--inspect` to drive it over CDP; [EXTENSIONS.md §6](EXTENSIONS.md#6-testing-recipe) has the recipe.
- One process per profile (`requestSingleInstanceLock` at the top of `main.ts`). If an instance is already running with the same profile, `npm start` / `npm run dev` exits at once with `[Main] Already running with this profile…` and the running instance, with its old code, opens a new window. Quit it first, or use your own `--user-data-dir`, which gets its own lock. Windows of separate processes are not cycled by Cmd+` and not shown together in App Exposé.
- The app icon is `resources/icon.svg`; `resources/icon.png` (1024 px, `rsvg-convert -w 1024 -h 1024 resources/icon.svg -o resources/icon.png`) is what the app loads: `app.dock.setIcon` on macOS, the window `icon` on Windows/Linux. `electron .` runs inside `node_modules/electron/dist/Electron.app`, so Finder, the Dock tooltip and the bold app name in the menu bar still say Electron; only a packaged bundle changes those.
- `app.name` is `productName` from `package.json` (`Sygn`), and it names the `userData` folder (`~/Library/Application Support/Sygn` on macOS). Changing it moves the profile: the app starts with an empty one, and nothing carries the old folder over. `bin/sygn-mcp.cjs` computes the same folder from its `APP_NAME`.

## Testing in a separate instance

- Give the instance a profile of its own with `--user-data-dir=<dir>`, which also gets its own single-instance lock. Drive it over CDP with `--remote-debugging-port`, and its main process with `--inspect`: the recipe is in [EXTENSIONS.md §6](EXTENSIONS.md#6-testing-recipe). Its ports may be taken by an instance someone else started (that instance's pages then show up in `/json/list`): pick others.
- To test without rebuilding the shared `dist/` (instances started from it load the new code on their next start), build the three targets into a folder of your own (`vite build -c vite.<target>.config.ts --outDir <dir>/dist/<target>`), add a `package.json` there whose `main` is `dist/main/sygn.js` and a `node_modules` symlink to the repo's, and run `electron <dir> --user-data-dir=<profile>`.
- A test window behind other windows is occluded: its pages read `hidden`, get no `requestAnimationFrame`, run timers on whole seconds, and `Input.synthesizePinchGesture` hangs. Start it with `--disable-backgrounding-occluded-windows`, which keeps them `visible` without taking focus.
- History made by script (`location.href = …` through `executeJavaScript`) has no user gesture, so Chromium skips those entries and `canGoBack()` is false: a swipe then goes to the page. Make test history with `webContents.loadURL(…)` from main (over `--inspect`: `process.mainModule.require('electron')`).
- Synthetic input over CDP: a trackpad pinch is `Input.synthesizePinchGesture` with `gestureSourceType: 'mouse'`; a swipe is a run of `Input.dispatchMouseEvent` `mouseWheel` events every 16 ms (rising, steady, then decaying ×0.88 as inertia), with the Alt modifier for the swipe across tabs; a file drop is `Input.dispatchDragEvent` with `files`.
- Menu accelerators need a focused window: call the menu item's `click()` instead (EXTENSIONS.md §6). A native context menu cannot be clicked over CDP: see [Context menus](architecture/overlay.md#context-menus).
- `TabManager.findQuery` answers only in the `'find'` mode: run `browserAPI.runCommand('page.find')` from the overlay page first.

## Unit tests

`tests/unit/*.test.ts`, run by `node --test` with `tests/unit/hooks.ts` loaded first: it resolves `@/…` and imports without `.ts` the way Vite does, so a test imports a module of `src/` as it is (`../../src/shared/address.ts`), without a build. Only modules that do not import `electron` or the DOM at load can be tested this way: today the pure parts of the omnibar (`resolveInput.ts`), the command registry, search engines and `address.ts`.

- `rules.test.ts` checks rules of `CLAUDE.md` in the source, with the TypeScript parser: the `DEFAULT_SETTINGS` of `main.ts` and of the Settings page agree (a key main has alone must be named in the test, with why), `src/main` calls no `writeFileSync` outside `writeFileAtomic.ts`, and every `webRequest` listener is set in `syncWebRequestHandlers` with `null` when its setting is off. Each check was seen to fail on a copy of `src` with the rule broken.
- Behaviour nobody has decided on yet goes in as a `test.todo` that says what happens now: it passes, and `node --test` counts it.

## End-to-end tests

`tests/e2e/*.test.ts`, run by `node --test` (Node runs the TypeScript itself, so only erasable syntax: no enums, namespaces or constructor parameter properties). `npm run test:e2e` builds the three targets into a temp folder (not `dist/`), then runs the files three at a time, each in a process of its own with an app instance of its own on a temp profile. `npm run test:e2e -- tabs session` runs the files whose path contains `tabs` or `session`; options starting with `--` go to `node --test` (`--test-name-pattern=…`). `SYGN_E2E_APP=<dir>` tests an app folder built earlier, `SYGN_E2E_KEEP=1` keeps the build and the profiles, `SYGN_E2E_VERBOSE=1` prints the apps' output, `SYGN_E2E_ONSCREEN=1` leaves the windows on screen.

- **How a test drives the app** (`tests/e2e/lib/app.ts`). Electron runs with `--inspect=0 --remote-debugging-port=0` (random ports, read from its stderr) and `SYGN_E2E=1`, which makes `main.ts` put `windowManagers`, `spaces` (`allSpaces`), `historyManager` and the settings on `globalThis.__sygnE2E`. `app.eval(fn, ...args)` runs `fn(ctx, ...args)` in the main process over the inspector: `fn` is sent as source, so it sees only `ctx` and its arguments, never the test file's variables. `ctx` has `mgr(i)` (window `i`'s `TabManager`, private fields included), `state(i)` (`getState()`), `wc(tabId)`, `overlay(i)`, `command(id)` (`browserAPI.runCommand` from the overlay, as the command palette runs it: main closes the overlay first) and `hotkey(id)` (the command's handler as its hotkey runs it, the overlay left open: a second Ctrl+Tab). `app.inTab` and `app.inOverlay` run a function in a page; `app.click`, `app.type` and `app.press` send trusted input with `sendInputEvent`; `app.pageCdp(webContentsId)` opens a CDP session on a page, and `app.pageText` reads text in closed shadow roots (the error page).
- **Waiting.** `app.waitFor(fn)` polls `fn` in main until it is truthy; `app.poll` does the same in the test. No fixed sleeps: Chromium writes scroll positions and form values into an entry's page state a second or more after the change, more under load, so `app.commitPageState(tabId, change)` waits until it has.
- **Isolation.** Each file starts its instance in `before` and quits it in `after`; most files reset to one tab in `beforeEach`. `app.restart()` quits and starts again on the same profile; the `settings` and `session` options of `launch` write `settings.json` / `session.json` before the start. Test pages come from `TestServer` (`lib/server.ts`); `127.0.0.1` and `localhost` on its port are two sites.
- **Random runs.** `orderings.test.ts` runs seeded sequences of tab operations and checks the orderings after each step; a failure names its seed and step and the steps before it, `SYGN_E2E_SEED=<n>` runs that seed alone, and each run prints how often every operation took effect (a path no run takes tests nothing). A wrong change it may miss gets a test of its own: `tabs.test.ts` has one for the pinned tabs' place on ⌘⇧T, which only one seed in four caught.
- **Dialogs.** `app.stubDialogs(answers)` replaces `dialog.showMessageBox` and `showMessageBoxSync` (permission prompts, the crash and `beforeunload` sheets) and records them for `app.dialogs()`.
- **Exceptions in main.** An exception nothing catches would show Electron's "Uncaught Exception" box, which holds the process, a quit too, until clicked. The harness prints it instead, and `app.quit()` fails the file on it.
- **Measured pitfalls.** The inspector runs an evaluation as a V8 interrupt, which can land in the middle of main's synchronous code (a test saw `openTab`'s new tab in `tabs` but not yet active): `app.eval` waits for a task of its own first. A test window in the background is not key, so `webContents.isFocused()` reads false whatever the app does: check that the app called `focus()` instead. The windows are moved off the left edge of the screen, as far as macOS lets them (a 40 px strip stays), out of the way of the user's pointer and keyboard; their pages stay `visible` and draw at 60 fps there (measured). A test window still takes the keyboard when it opens.
- Not covered: the swipe and pinch gestures, the title bar strip's auto-hide, the ⌥ link hint and extensions.

## Conventions

- Follow DRY and SOLID; keep separate concerns in separate files.
- Name a file after its main class or export (`TabManager.ts`, `TabSwitcher.tsx`).

- Each component gets its own folder: `src/renderer/components/Foo/Foo.tsx` plus `Foo.css`. The file name matches the main export.
- CSS uses BEM-style classes: `.Foo__element` for elements and `.Foo__element.--modifier` for modifiers, styled with Tailwind `@apply` (see `TabSwitcher.css`). PostCSS has no nesting plugin, so write selectors flat. Move the CSS into its own file once a component goes past about 400 lines.
- When importing from outside the current folder or component module, use the `@/` alias. It is configured in `tsconfig.json` and in all three Vite configs, though existing code mostly uses relative paths.

- UI conventions of the overlay (pointer events, list rows and the mouse, context menus, the backdrop): [overlay.md](architecture/overlay.md#conventions).

- Commits follow Conventional Commits, with `/`-nested scopes where they help, e.g. `feat(renderer/TabSwitcher): …` or `fix(main/security): …`.
