# Developer guide

Build, run, test and code conventions. How the app is built: the docs in [architecture/](architecture/), listed in `CLAUDE.md`.

## Commands

There is no test runner and no linter.

- `npm run dev`: builds main and preload once, starts the Vite dev server for the renderer (`http://localhost:5173`, with HMR), then launches Electron after `sleep 2`.
- `npm run build`: main → `dist/main/sygn.js` (Vite names it after `name` in `package.json`), preload → `dist/preload/{preload-ui,preload-tab,preload-extension-compat}.js`, renderer → `dist/renderer/`.
- `npm start`: runs `electron .` (the entry is `main` in `package.json`).
- `npm run build:main`, `npm run build:preload`, `npm run build:renderer`: rebuild a single target. `npm run dev:main` and `npm run dev:preload` are `--watch` variants that `npm run dev` does not use.
- Typecheck with `npx tsc --noEmit`. Vite/esbuild strips types without checking them, so a passing build does not mean the types are correct.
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

## Conventions

- Follow DRY and SOLID; keep separate concerns in separate files.
- Name a file after its main class or export (`TabManager.ts`, `TabSwitcher.tsx`).

- Each component gets its own folder: `src/renderer/components/Foo/Foo.tsx` plus `Foo.css`. The file name matches the main export.
- CSS uses BEM-style classes: `.Foo__element` for elements and `.Foo__element.--modifier` for modifiers, styled with Tailwind `@apply` (see `TabSwitcher.css`). PostCSS has no nesting plugin, so write selectors flat. Move the CSS into its own file once a component goes past about 400 lines.
- When importing from outside the current folder or component module, use the `@/` alias. It is configured in `tsconfig.json` and in all three Vite configs, though existing code mostly uses relative paths.

- UI conventions of the overlay (pointer events, list rows and the mouse, context menus, the backdrop): [overlay.md](architecture/overlay.md#conventions).

- Commits follow Conventional Commits, with `/`-nested scopes where they help, e.g. `feat(renderer/TabSwitcher): …` or `fix(main/security): …`.
