/**
 * Launches the built app on a profile of its own and drives it through the main process's
 * Node inspector. Each instance gets random ports (`--inspect=0`, `--remote-debugging-port=0`),
 * so tests run side by side and next to instances someone else started.
 *
 * The app is built by tests/e2e/run.ts into `SYGN_E2E_APP`. `SYGN_E2E=1` makes main.ts put its
 * window managers on `globalThis.__sygnE2E`; PRELUDE below adds the helpers tests call as `ctx`.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { Cdp } from './cdp.ts';

const require = createRequire(import.meta.url);

/** A tab as `TabManager.getState()` has it. */
export interface TabState {
  id: string;
  url: string;
  title: string;
  openerId?: string;
  pinned?: { url: string; title: string };
  keepAwake?: boolean;
  navHistory?: { entries: string[]; currentIndex: number };
}

/** `TabManager.getState()`: a window's tabs and both orderings. */
export interface WindowState {
  tabs: TabState[];
  openOrder: string[];
  switchHistory: string[];
  activeTabId: string | null;
}

/**
 * What a function run in the main process gets as its first argument. Runs there, so it may
 * not use anything from the test file's scope: pass values as arguments.
 */
export interface Ctx {
  electron: typeof import('electron');
  /** `require` of the main bundle, for app modules and node builtins. */
  require: NodeJS.Require;
  /** The window managers' map of main.ts (BrowserWindow.id → TabManager). */
  managers: Map<number, any>;
  historyManager: any;
  settings(): Record<string, any>;
  /** Browser windows (those with a TabManager), oldest first. */
  windows(): Electron.BrowserWindow[];
  win(i?: number): Electron.BrowserWindow;
  /** The TabManager of window `i`. Its private fields are plain properties here. */
  mgr(i?: number): any;
  state(i?: number): WindowState;
  tab(id: string, i?: number): any;
  /** The webContents of tab `id`, undefined while it has no view. */
  wc(id: string, i?: number): Electron.WebContents | undefined;
  activeId(i?: number): string | null;
  activeWc(i?: number): Electron.WebContents | undefined;
  overlay(i?: number): Electron.WebContents;
  /** Runs `fn(...args)` in a page's main world, with a user gesture. */
  inPage<T>(wc: Electron.WebContents, fn: (...args: any[]) => T, ...args: unknown[]): Promise<Awaited<T>>;
  /**
   * `window.browserAPI.runCommand(id)` from window `i`'s overlay, as the command palette runs it:
   * main closes the overlay first, then runs the command's handler.
   */
  command(id: string, i?: number): Promise<void>;
  /** The command's handler as its hotkey runs it (the menu accelerator: `byKey`), the overlay left as it is. */
  hotkey(id: string, i?: number): void;
  /** The overlay's mode ('hidden', 'omnibar', 'tab-switcher', …). */
  uiMode(i?: number): string;
}

/** Marks an exception nothing caught in the main process, in the app's output. */
const UNCAUGHT = '[e2e] Uncaught exception in main:';

// Installed in the main process once per connection. Plain JS: it is sent as text.
const PRELUDE = `(() => {
  const hook = globalThis.__sygnE2E;
  if (!hook) throw new Error('globalThis.__sygnE2E is missing: was the app started with SYGN_E2E=1?');
  const req = process.mainModule.require.bind(process.mainModule);
  const electron = req('electron');
  const ctx = {
    electron,
    require: req,
    managers: hook.windowManagers,
    historyManager: hook.historyManager,
    settings: hook.settings,
    windows() {
      return electron.BrowserWindow.getAllWindows()
        .filter((w) => hook.windowManagers.has(w.id))
        .sort((a, b) => a.id - b.id);
    },
    win(i = 0) {
      const w = ctx.windows()[i];
      if (!w) throw new Error('no window ' + i + ' (' + ctx.windows().length + ' open)');
      return w;
    },
    mgr(i = 0) { return hook.windowManagers.get(ctx.win(i).id); },
    state(i = 0) { return ctx.mgr(i).getState(); },
    tab(id, i = 0) { return ctx.mgr(i).tabs.get(id); },
    wc(id, i = 0) {
      const wc = ctx.tab(id, i)?.view?.webContents;
      return wc && !wc.isDestroyed() ? wc : undefined;
    },
    activeId(i = 0) { return ctx.mgr(i).activeTabId; },
    activeWc(i = 0) { const id = ctx.activeId(i); return id ? ctx.wc(id, i) : undefined; },
    overlay(i = 0) { return ctx.mgr(i).uiView.webContents; },
    inPage(wc, fn, ...args) {
      return wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true);
    },
    command(id, i = 0) {
      return ctx.overlay(i).executeJavaScript('window.browserAPI.runCommand(' + JSON.stringify(id) + ')', true);
    },
    hotkey(id, i = 0) {
      hook.runCommand(id, ctx.win(i), true);
    },
    uiMode(i = 0) { return ctx.mgr(i).currentMode; },
  };
  // An exception nothing catches in main would show Electron's "Uncaught Exception" box, which
  // holds the process (a quit too) until someone clicks it. Printed instead, and quit() fails on it.
  if (!hook.catching) {
    hook.catching = true;
    process.on('uncaughtException', (err) => {
      console.error('${UNCAUGHT} ' + ((err && err.stack) || err));
    });
  }
  // Windows go as far left as macOS lets them (a 40 px strip stays on screen): out of the way
  // of the user's pointer and keyboard. Pages there stay visible and draw at 60 fps.
  if (!hook.parking && process.env.SYGN_E2E_ONSCREEN !== '1') {
    const park = (w) => {
      if (w.isDestroyed()) return;
      const b = w.getBounds();
      w.setBounds({ x: -100000, y: b.y, width: b.width, height: b.height });
    };
    hook.parking = true;
    electron.app.on('browser-window-created', (_e, w) => setImmediate(() => park(w)));
    for (const w of electron.BrowserWindow.getAllWindows()) park(w);
  }
  globalThis.__e2e = ctx;
  return true;
})()`;

export interface LaunchOptions {
  /** Written to settings.json before the start (merged over DEFAULT_SETTINGS by the app). */
  settings?: Record<string, unknown>;
  /** Written to session.json before the start. */
  session?: unknown;
  /** A profile to start on, e.g. the one of an earlier instance; a new temp folder otherwise. */
  profile?: string;
  /** More command-line switches. */
  args?: string[];
  /** More environment variables. */
  env?: Record<string, string>;
  /** Wait for a browser window with a loaded overlay (default true). */
  waitForWindow?: boolean;
}

/** What a wait returns: the first value that was not falsy. */
export type Truthy<T> = Exclude<T, false | null | undefined | 0 | ''>;

export interface WaitOptions {
  timeout?: number;
  interval?: number;
  /** Named in the timeout error. */
  what?: string;
}

const appDir = (): string => {
  const dir = process.env.SYGN_E2E_APP;
  if (!dir || !fs.existsSync(path.join(dir, 'dist/main/sygn.js'))) {
    throw new Error('SYGN_E2E_APP is not a built app: run the tests with `npm run test:e2e`.');
  }
  return dir;
};

let instances = 0;

export class App {
  /** Everything the app printed, stdout and stderr. */
  output = '';
  /** Port of `--remote-debugging-port`: pages, popups, service workers. */
  cdpPort = 0;
  readonly id = ++instances;
  private main!: Cdp;
  private exited: Promise<number | null>;
  private ownsProfile: boolean;
  /** Keep the profile after quit, for a test that starts again on it. */
  keepProfile = false;
  readonly proc: ChildProcess;
  readonly profile: string;

  private constructor(proc: ChildProcess, profile: string, ownsProfile: boolean) {
    this.proc = proc;
    this.profile = profile;
    this.ownsProfile = ownsProfile;
    this.exited = new Promise((resolve) => proc.once('exit', (code) => resolve(code)));
    const collect = (chunk: Buffer) => {
      const text = chunk.toString();
      this.output += text;
      if (process.env.SYGN_E2E_VERBOSE) process.stderr.write(text.replace(/^/gm, `[app${this.id}] `));
    };
    proc.stdout!.on('data', collect);
    proc.stderr!.on('data', collect);
    // The test process may die first: take the app with it.
    const kill = () => { try { proc.kill('SIGKILL'); } catch { /* gone */ } };
    process.once('exit', kill);
    proc.once('exit', () => process.off('exit', kill));
  }

  static async launch(opts: LaunchOptions = {}): Promise<App> {
    const profile = opts.profile ?? fs.mkdtempSync(path.join(os.tmpdir(), 'sygn-e2e-profile-'));
    if (opts.settings) {
      fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify(opts.settings));
    }
    if (opts.session) fs.writeFileSync(path.join(profile, 'session.json'), JSON.stringify(opts.session));

    const electronBin: string = require('electron');
    const proc = spawn(electronBin, [
      // Never the active app: the user keeps the keyboard and their Space (background.cjs).
      ...(process.env.SYGN_E2E_FOCUS === '1' ? [] : ['-r', path.join(import.meta.dirname, 'background.cjs')]),
      appDir(),
      `--user-data-dir=${profile}`,
      '--inspect=0',
      '--remote-debugging-port=0',
      // A window behind others would read `hidden`: no rAF, timers on whole seconds.
      '--disable-backgrounding-occluded-windows',
      ...(opts.args ?? []),
    ], {
      env: { ...process.env, ...opts.env, NODE_ENV: 'production', SYGN_E2E: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const app = new App(proc, profile, !opts.profile);
    try {
      const inspector = await app.waitForOutput(/Debugger listening on (ws:\/\/\S+)/, 'the main process inspector');
      app.cdpPort = Number((await app.waitForOutput(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/, 'DevTools'))[1]);
      app.main = await Cdp.connect(inspector[1]);
      await app.poll(async () => {
        try { return await app.main.evaluate(PRELUDE); } catch { return false; }
      }, { what: 'the e2e hook in main' });
      if (opts.waitForWindow !== false) {
        await app.waitFor((ctx) => {
          const w = ctx.windows()[0];
          return !!w && !ctx.overlay().isLoading() && ctx.activeId() !== null;
        }, { what: 'the first window', timeout: 15000 });
      }
    } catch (err) {
      await app.kill();
      throw new Error(`${(err as Error).message}\n--- app output ---\n${app.output}`);
    }
    return app;
  }

  /**
   * Runs `fn(ctx, ...args)` in the main process and returns its (awaited) result, which must
   * survive JSON. `fn` is sent as source: it sees only `ctx` and its arguments.
   *
   * The inspector runs an evaluation as a V8 interrupt, which can come in the middle of the main
   * process's synchronous code (openTab had added a tab and not yet switched to it): `fn` waits
   * for a task of its own first.
   */
  async eval<T, A extends unknown[]>(fn: (ctx: Ctx, ...args: A) => T, ...args: A): Promise<Awaited<T>> {
    return this.main.evaluate<Awaited<T>>(
      `(async () => { await new Promise((r) => setImmediate(r)); return (${fn})(globalThis.__e2e, ...${JSON.stringify(args)}); })()`,
    );
  }

  /** Polls `fn(ctx, ...args)` in main until it returns something truthy, and returns that. */
  async waitFor<T, A extends unknown[]>(fn: (ctx: Ctx, ...args: A) => T, opts: WaitOptions = {}, ...args: A): Promise<Truthy<Awaited<T>>> {
    return this.poll(() => this.eval(fn, ...args), opts);
  }

  /** Polls `fn` in the test process until it returns something truthy, and returns that. */
  async poll<T>(fn: () => T | Promise<T>, { timeout = 5000, interval = 50, what = 'a condition' }: WaitOptions = {}): Promise<Truthy<T>> {
    const deadline = Date.now() + timeout;
    let last: unknown;
    let lastError: unknown;
    for (;;) {
      try {
        last = await fn();
        lastError = undefined;
        if (last) return last as Truthy<T>;
      } catch (err) {
        lastError = err;
      }
      if (Date.now() > deadline) {
        const why = lastError ? `last error: ${(lastError as Error).message}` : `last value: ${JSON.stringify(last)}`;
        throw new Error(`Timed out after ${timeout} ms waiting for ${what} (${why})`);
      }
      await new Promise((r) => setTimeout(r, interval));
    }
  }

  /** Window `i`'s tabs and orderings. */
  state(i = 0): Promise<WindowState> {
    return this.eval((ctx, i) => ctx.state(i), i);
  }

  /** Opens `url` in a new foreground tab of window `i`, waits for it to load, returns its id. */
  async openTab(url: string, i = 0): Promise<string> {
    const id = await this.eval((ctx, url, i) => ctx.mgr(i).openTab(url) as string, url, i);
    await this.waitForLoad(id, i);
    return id;
  }

  /** Waits until tab `id` has a view that has stopped loading, and returns its URL. */
  waitForLoad(id: string, i = 0, timeout = 10000): Promise<string> {
    return this.poll(() => this.eval((ctx, id, i) => {
      const wc = ctx.wc(id, i);
      return wc && !wc.isLoading() && wc.getURL() ? wc.getURL() : false;
    }, id, i), { what: `tab ${id} to load`, timeout });
  }

  /** Runs `fn(...args)` in tab `id`'s page (main world, with a user gesture). */
  inTab<T, A extends unknown[]>(id: string, fn: (...args: A) => T, ...args: A): Promise<Awaited<T>> {
    return this.eval((ctx, id, src, args) => {
      const wc = ctx.wc(id);
      if (!wc) throw new Error('tab ' + id + ' has no page');
      return wc.executeJavaScript('(' + src + ')(...' + JSON.stringify(args) + ')', true);
    }, id, String(fn), args) as Promise<Awaited<T>>;
  }

  /**
   * Runs `change` (a scroll, typing) and waits until Chromium has written it into the page state
   * of tab `id`'s current history entry, which it does a second or more later. That state is what
   * reopening, sleep and the session restore.
   */
  async commitPageState(id: string, change: () => Promise<unknown>, timeout = 10000): Promise<void> {
    const state = () => this.eval((ctx, id) => {
      const h = ctx.wc(id)!.navigationHistory;
      return h.getEntryAtIndex(h.getActiveIndex())?.pageState ?? '';
    }, id);
    const before = await state();
    await change();
    await this.poll(async () => (await state()) !== before, { what: `tab ${id}'s page state`, timeout, interval: 100 });
  }

  /** Runs `fn(...args)` in window `i`'s overlay page, where `window.browserAPI` is. */
  inOverlay<T, A extends unknown[]>(fn: (...args: A) => T, ...args: A): Promise<Awaited<T>> {
    return this.eval((ctx, src, args) => ctx.overlay().executeJavaScript('(' + src + ')(...' + JSON.stringify(args) + ')', true), String(fn), args) as Promise<Awaited<T>>;
  }

  /**
   * Runs a command of src/shared/commands.ts in window `i` from its overlay, as the command palette
   * does: the overlay closes first. A command that acts on the open overlay (a second Ctrl+Tab)
   * needs `hotkey`.
   */
  command(id: string, i = 0): Promise<void> {
    return this.eval((ctx, id, i) => ctx.command(id, i), id, i);
  }

  /** Runs a command in window `i` as its hotkey does, the overlay left as it is. */
  hotkey(id: string, i = 0): Promise<void> {
    return this.eval((ctx, id, i) => ctx.hotkey(id, i), id, i);
  }

  /**
   * A CDP session on the page target whose webContents is `webContentsId` (found through
   * `webContents.fromDevToolsTargetId`). Close it when done.
   */
  async pageCdp(webContentsId: number): Promise<Cdp> {
    const targets: Array<{ id: string; type: string; webSocketDebuggerUrl: string }> =
      await (await fetch(`http://127.0.0.1:${this.cdpPort}/json/list`)).json();
    const ids = targets.map((t) => t.id);
    const index = await this.eval((ctx, ids, wcId) =>
      ids.findIndex((t) => ctx.electron.webContents.fromDevToolsTargetId(t)?.id === wcId), ids, webContentsId);
    if (index < 0) throw new Error(`no DevTools target for webContents ${webContentsId}`);
    return Cdp.connect(targets[index].webSocketDebuggerUrl);
  }

  /**
   * Clicks the element `selector` matches in tab `id`'s page with trusted input (a user gesture),
   * at its centre. `modifiers`: 'meta', 'shift', 'alt', 'control'; `button`: 'left' or 'middle'.
   */
  async click(id: string, selector: string, opts: { modifiers?: string[]; button?: 'left' | 'middle' } = {}): Promise<void> {
    const point = await this.inTab(id, (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      const w = window as any;
      w.__e2eDown = false;
      addEventListener('mousedown', () => { w.__e2eDown = true; }, { capture: true, once: true });
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    }, selector);
    if (!point) throw new Error(`No element matches ${selector} in tab ${id}`);
    // A page whose window is not on screen (a test instance's: background.cjs) can drop a mouse
    // down that comes soon after it loads or comes back to the front (measured: the first click
    // lost, the second, 1.5 s later, arrived). A click whose mouse down did not arrive is sent
    // again; one that arrived, or that took the page away (a link), never is.
    const arrived = () => this.inTab(id, () => (window as any).__e2eDown !== false).catch(() => true);
    const deadline = Date.now() + 5000;
    for (;;) {
      await this.eval((ctx, id, point, opts) => {
        const wc = ctx.wc(id)!;
        const base = { x: point.x, y: point.y, button: opts.button ?? 'left', clickCount: 1, modifiers: opts.modifiers ?? [] } as const;
        wc.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y, modifiers: base.modifiers as any });
        wc.sendInputEvent({ ...base, type: 'mouseDown' } as any);
        wc.sendInputEvent({ ...base, type: 'mouseUp' } as any);
      }, id, point, opts);
      const sentAt = Date.now();
      while (Date.now() - sentAt < 500) {
        if (await arrived()) return;
        await sleep(25);
      }
      if (Date.now() > deadline) throw new Error(`No click on ${selector} reached tab ${id}'s page in 5 s`);
    }
  }

  /**
   * Types `text` with trusted input where the keyboard is in `target`: the overlay of window 0, or
   * a tab's page. Focus the field first (a click, or the overlay's own autofocus).
   */
  async type(target: 'overlay' | string, text: string): Promise<void> {
    await this.eval((ctx, target, text) => {
      const wc = target === 'overlay' ? ctx.overlay() : ctx.wc(target)!;
      wc.focus();
      return wc.insertText(text);
    }, target, text);
  }

  /**
   * Presses a key (Electron's key names: 'Enter', 'Escape', 'Tab', 'Down', 'A' …) with trusted
   * input in `target`, as `type` does. `modifiers`: 'meta', 'shift', 'alt', 'control'.
   */
  async press(target: 'overlay' | string, keyCode: string, modifiers: string[] = []): Promise<void> {
    await this.eval((ctx, target, keyCode, modifiers) => {
      const wc = target === 'overlay' ? ctx.overlay() : ctx.wc(target)!;
      wc.focus();
      wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers: modifiers as any });
      if (keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r', modifiers: modifiers as any });
      wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers: modifiers as any });
    }, target, keyCode, modifiers);
  }

  /**
   * Holds ⌥/Alt down, or lets go of it, in tab `id`'s page: a key event the app follows through
   * `before-input-event` (altKey.ts), as it does the user's. The page gets it too.
   */
  async holdAlt(id: string, down: boolean, i = 0): Promise<void> {
    await this.eval((ctx, id, down, i) => {
      ctx.wc(id, i)!.sendInputEvent({ type: down ? 'keyDown' : 'keyUp', keyCode: 'Alt', modifiers: down ? ['alt'] : [] });
    }, id, down, i);
  }

  /**
   * Makes window `i` read as focused or not (`isFocused()`), whatever the system says, and tells
   * the app (`browser-window-focus` / `-blur`; a blur lets go of ⌥, as a real one does): the
   * auto-hiding title bar and the link hint follow the pointer only in the focused window. A test
   * window is never focused (background.cjs), unless SYGN_E2E_FOCUS=1. The window also reads as
   * visible (`isVisible()`), focused or not: macOS counts a window of an app that may not be
   * active as hidden, and the title bar strip comes only in a visible one.
   */
  async fakeFocus(on: boolean, i = 0): Promise<void> {
    await this.eval((ctx, on, i) => {
      const w = ctx.win(i) as any;
      w.isFocused = () => on;
      w.isVisible = () => true;
      ctx.electron.app.emit(on ? 'browser-window-focus' : 'browser-window-blur', {}, w);
    }, on, i);
  }

  /**
   * Puts the pointer, as `screen.getCursorScreenPoint` tells it, at `point` of window `i`'s content
   * area (0, 0 is its top left), wherever the window is; null gives back the real pointer. No mouse
   * event reaches a page: send one too where the page must see it.
   */
  async fakePointer(point: { x: number; y: number } | null, i = 0): Promise<void> {
    await this.eval((ctx, point, i) => {
      const g = globalThis as any;
      const { screen } = ctx.electron;
      g.__e2eCursor ??= screen.getCursorScreenPoint;
      if (!point) {
        screen.getCursorScreenPoint = g.__e2eCursor;
        return;
      }
      const w = ctx.win(i);
      screen.getCursorScreenPoint = () => {
        const c = w.getContentBounds();
        return { x: c.x + point.x, y: c.y + point.y };
      };
    }, point, i);
  }

  /**
   * Replaces `dialog.showMessageBox` and `showMessageBoxSync` (permission prompts, sheets,
   * confirmations) with a stub that records each call into `dialogs()` and answers with the next of
   * `answers` (default: the dialog's cancel button, checkbox as it was).
   */
  async stubDialogs(answers: Array<{ response: number; checkboxChecked?: boolean }> = []): Promise<void> {
    await this.eval((ctx, answers) => {
      const g = globalThis as any;
      g.__e2eDialogs = [];
      g.__e2eAnswers = answers;
      const { dialog } = ctx.electron;
      g.__e2eShowMessageBox ??= dialog.showMessageBox;
      const answer = (a: any, b?: any) => {
        const options = b ?? a;
        g.__e2eDialogs.push({ message: options.message, detail: options.detail, buttons: options.buttons, checkboxLabel: options.checkboxLabel });
        const next = g.__e2eAnswers.shift() ?? { response: options.cancelId ?? 0 };
        return { response: next.response, checkboxChecked: next.checkboxChecked ?? !!options.checkboxChecked };
      };
      (dialog as any).showMessageBox = async (a: any, b?: any) => answer(a, b);
      (dialog as any).showMessageBoxSync = (a: any, b?: any) => answer(a, b).response;
    }, answers);
  }

  /** The message boxes shown since `stubDialogs`. */
  dialogs(): Promise<Array<{ message: string; detail?: string; buttons: string[]; checkboxLabel?: string }>> {
    return this.eval(() => (globalThis as any).__e2eDialogs ?? []);
  }

  /** A JSON file of the profile (session.json, settings.json, …), or undefined if there is none. */
  readProfileJson<T = any>(name: string): T | undefined {
    const file = path.join(this.profile, name);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as T : undefined;
  }

  /** Quits and starts again on the same profile, as the user reopening the app. */
  async restart(opts: Omit<LaunchOptions, 'profile'> = {}): Promise<App> {
    this.keepProfile = true;
    await this.quit();
    const next = await App.launch({ ...opts, profile: this.profile });
    // The new instance cleans up the profile this one made.
    next.ownsProfile = this.ownsProfile;
    return next;
  }

  /** The notice (toast) of window `i`: its text and whether it shows; null before the first one. */
  toast(i = 0): Promise<{ text: string; detail: string; shown: boolean } | null> {
    return this.eval(async (ctx, i) => {
      const view = ctx.win(i).contentView.children.find((v: any) => v.webContents?.getURL().includes('setToast')) as any;
      if (!view) return null;
      return view.webContents.executeJavaScript(`({
        text: document.getElementById('text').textContent,
        detail: document.getElementById('detail').textContent,
        shown: document.getElementById('toast').classList.contains('shown'),
      })`);
    }, i);
  }

  /** Waits for window `i` to show a notice whose text contains `text`. */
  waitForToast(text: string, i = 0): Promise<{ text: string; detail: string; shown: boolean }> {
    return this.poll(async () => {
      const t = await this.toast(i);
      return t?.shown && t.text.includes(text) ? t : null;
    }, { what: `the notice "${text}"` });
  }

  /**
   * The text of tab `id`'s page, closed shadow roots included (the error page draws in one), read
   * over CDP: no script of the page's own can see it.
   */
  async pageText(id: string): Promise<string> {
    const wcId = await this.eval((ctx, id) => ctx.wc(id)?.id ?? -1, id);
    const cdp = await this.pageCdp(wcId);
    try {
      const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
      const parts: string[] = [];
      const walk = (node: any) => {
        if (node.nodeType === 3 && node.parentId !== undefined) parts.push(node.nodeValue);
        if (node.nodeName === 'STYLE' || node.nodeName === 'SCRIPT') return;
        for (const child of [...(node.shadowRoots ?? []), ...(node.children ?? [])]) walk(child);
      };
      walk(root);
      return parts.join(' ').replace(/\s+/g, ' ').trim();
    } finally {
      cdp.close();
    }
  }

  /**
   * Quits as ⌘Q does (the session and the rest are saved) and waits for the process to end. Fails
   * if it does not end in `timeout`, or if the main process had an exception nothing caught.
   */
  async quit(timeout = 15000): Promise<void> {
    if (this.proc.exitCode === null) {
      // Node holds the exit until the inspector's client disconnects: let go before the quit runs.
      try {
        await this.main.evaluate("setTimeout(() => process.mainModule.require('electron').app.quit(), 50), true");
      } catch { /* already going */ }
      this.main.close();
      let timer: NodeJS.Timeout | undefined;
      const done = await Promise.race([
        this.exited.then(() => true),
        new Promise<false>((r) => { timer = setTimeout(() => r(false), timeout); }),
      ]);
      clearTimeout(timer);
      if (!done) {
        await this.kill();
        this.assertNoUncaught();
        const tail = this.output.trim().split('\n').slice(-20).join('\n');
        throw new Error(`The app did not quit within ${timeout} ms\n--- app output (end) ---\n${tail}`);
      }
      // A crash in Chromium's shutdown, after the quit work and the windows (a CHECK: SIGTRAP on
      // macOS), ends the process by a signal, and macOS writes a crash report nobody reads.
      if (this.proc.signalCode !== null) {
        this.cleanup();
        const tail = this.output.trim().split('\n').slice(-20).join('\n');
        throw new Error(`The app crashed on quit (${this.proc.signalCode})\n--- app output (end) ---\n${tail}`);
      }
    }
    this.cleanup();
    this.assertNoUncaught();
  }

  /** Throws if the main process had an exception nothing caught (see UNCAUGHT). */
  assertNoUncaught() {
    const at = this.output.indexOf(UNCAUGHT);
    if (at >= 0) throw new Error(`The main process threw:\n${this.output.slice(at, at + 1500)}`);
  }

  /** Ends the process at once (SIGKILL): no quit work, as a crash. */
  async kill(): Promise<void> {
    if (this.proc.exitCode === null && this.proc.signalCode === null) {
      this.proc.kill('SIGKILL');
      await this.exited;
    }
    this.cleanup();
  }

  /** Deletes the profile once the app is gone, unless it was given or is kept for a restart. */
  private cleanup() {
    this.main?.close();
    if (this.ownsProfile && !this.keepProfile && !process.env.SYGN_E2E_KEEP) {
      fs.rmSync(this.profile, { recursive: true, force: true });
    }
  }

  private async waitForOutput(re: RegExp, what: string, timeout = 15000): Promise<RegExpExecArray> {
    const deadline = Date.now() + timeout;
    for (;;) {
      const m = re.exec(this.output);
      if (m) return m;
      if (this.proc.exitCode !== null || this.proc.signalCode !== null) {
        throw new Error(`The app exited (${this.proc.exitCode ?? this.proc.signalCode}) before ${what}`);
      }
      if (Date.now() > deadline) throw new Error(`Timed out after ${timeout} ms waiting for ${what}`);
      await sleep(50);
    }
  }
}

/** Starts an instance; a test file usually starts one in `before` and quits it in `after`. */
export const launch = (opts?: LaunchOptions) => App.launch(opts);

/**
 * Why a test that needs its window on screen is skipped (`test(name, { skip: needsScreen }, …)`),
 * or false where it runs. A test instance never becomes the active app (background.cjs): its
 * windows are on no screen, and a page there takes no wheel or pinch (measured: swipes and
 * pinches lost, clicks and keys arrive). SYGN_E2E_FOCUS=1 runs the instances as ordinary apps,
 * which take the keyboard and the Space when a window opens.
 */
export const needsScreen: string | false = process.platform === 'darwin' && process.env.SYGN_E2E_FOCUS !== '1'
  ? 'needs its window on screen, takes the focus: SYGN_E2E_FOCUS=1 npm run test:e2e -- <file>'
  : false;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
