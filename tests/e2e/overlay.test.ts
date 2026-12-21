/**
 * The overlay: what commands open, the omnibar, find in page and reassigned hotkeys
 * (docs/architecture/overlay.md, commands.md, settings-and-search.md).
 */
import assert from 'node:assert/strict';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import { launch, type App } from './lib/app.ts';
import { html, TestServer } from './lib/server.ts';

let app: App;
let server: TestServer;
let home: string;

before(async () => {
  server = await new TestServer().start();
  server.route('/search', (req, res) => {
    const q = new URL(req.url!, 'http://x').searchParams.get('q') ?? '';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html(`results for ${q}`));
  });
  server.route('/needles', html('needles', '<p>needle one</p><p>Needle two</p><p>needle three</p><p>haystack</p>'));
  // Typed text searches with an engine on the test server; no suggestions go out.
  app = await launch({
    settings: {
      searchEngines: [{ id: 'test', name: 'Test', keyword: 'tt', url: server.url('/search?q=%s') }],
      defaultSearchEngine: 'test',
      searchSuggestions: false,
    },
  });
  home = (await app.state()).openOrder[0];
});

after(async () => {
  await app?.quit();
  await server?.stop();
});

beforeEach(async () => {
  await app.eval((ctx, home) => {
    const m = ctx.mgr();
    m.hideUi();
    for (const id of [...m.openOrder]) if (id !== home) m.closeTab(id, true, false);
    m.switchToTab(home);
  }, home);
});

const mode = () => app.eval((ctx) => ctx.uiMode());
const overlayShown = () => app.eval((ctx) => ctx.win().contentView.children.includes(ctx.mgr().uiView));
/** Waits for the overlay's element `selector` to be in its DOM. */
const overlayHas = (selector: string) =>
  app.poll(() => app.inOverlay((s) => !!document.querySelector(s), selector), { what: `${selector} in the overlay` });

describe('commands open the overlay', () => {
  for (const [command, expected, selector] of [
    ['tab.new', 'omnibar', '.Omnibar'],
    ['page.openUrl', 'omnibar', '.Omnibar'],
    ['tab.switch', 'tab-switcher', '.TabSwitcher'],
    ['tab.search', 'tab-switcher', '.TabSwitcher'],
    ['view.commandPalette', 'tab-switcher', '.TabSwitcher'],
    ['page.find', 'find', '.FindBar'],
    ['view.history', 'history', null],
    ['view.extensions', 'extensions', null],
    ['view.taskManager', 'tasks', null],
  ] as const) {
    test(`${command} → ${expected}`, async () => {
      await app.openTab(server.url('/p/page'));
      await app.command(command);
      assert.equal(await mode(), expected);
      assert.equal(await overlayShown(), true, 'the overlay is on the window');
      if (selector) await overlayHas(selector);
      await app.inOverlay(() => (window as any).browserAPI.hideUi());
      await app.poll(async () => (await mode()) === 'hidden', { what: 'the overlay to hide' });
      assert.equal(await overlayShown(), false, 'hidden by taking the view off the window');
    });
  }

  test('Escape closes the omnibar and gives the keyboard back to the page', async () => {
    const t = await app.openTab(server.url('/p/page'));
    await app.command('tab.new');
    await overlayHas('.Omnibar__input');
    // Whether the page has the keyboard depends on the window being key, which a test window in
    // the background is not: record that the page was given it instead.
    await app.eval((ctx, t) => {
      const wc = ctx.wc(t)! as any;
      (globalThis as any).__e2eFocused = false;
      const focus = wc.focus;
      wc.focus = function (this: unknown) { (globalThis as any).__e2eFocused = true; return focus.apply(this); };
    }, t);
    await app.press('overlay', 'Escape');
    await app.poll(async () => (await mode()) === 'hidden', { what: 'the overlay to hide' });
    assert.equal(await app.eval(() => (globalThis as any).__e2eFocused), true, 'the page got the keyboard');
    await app.eval((ctx, t) => { delete (ctx.wc(t) as any).focus; }, t);
  });

  test('the title bar\'s New Tab, between Tabs and Pin Tab, is ⌘T; the URL turns the same omnibar into ⌘L', async () => {
    const url = server.url('/p/page');
    const t = await app.openTab(url);
    const inStrip = <T>(js: string) => app.eval((ctx, js) => ctx.win().webContents.executeJavaScript(js), js) as Promise<T>;
    const input = () => app.inOverlay(() => document.querySelector<HTMLInputElement>('.Omnibar__input')?.value);
    assert.deepEqual(await inStrip<string[]>("[...document.querySelectorAll('#tab-buttons .btn')].map((b) => b.id)"), ['tabs', 'new-tab', 'pin-tab']);

    await inStrip("document.getElementById('page').click()");
    await app.poll(async () => (await input()) === url, { what: 'the omnibar with the URL' });
    await inStrip("document.getElementById('new-tab').click()");
    await app.poll(async () => (await input()) === '', { what: 'the omnibar turned to a new tab' });
    await inStrip("document.getElementById('new-tab').click()");
    await app.poll(async () => (await mode()) === 'hidden', { what: 'a second click to close the omnibar' });

    await inStrip("document.getElementById('new-tab').click()");
    await overlayHas('.Omnibar__input');
    await app.type('overlay', server.url('/p/typed'));
    await app.press('overlay', 'Enter');
    const state = await app.poll(async () => { const s = await app.state(); return s.tabs.length === 3 && s; }, { what: 'the new tab' });
    assert.notEqual(state.activeTabId, t);
    assert.equal(await app.waitForLoad(state.activeTabId!), server.url('/p/typed'));
  });

  test('browser:// pages open as tabs', async () => {
    await app.command('view.settings');
    const s = await app.state();
    assert.equal(s.tabs.find((t) => t.id === s.activeTabId)!.url, 'browser://settings');
  });
});

describe('omnibar', () => {
  async function typeInOmnibar(command: 'tab.new' | 'page.openUrl', text: string) {
    await app.command(command);
    await overlayHas('.Omnibar__input');
    await app.poll(() => app.inOverlay(() => document.activeElement?.classList.contains('Omnibar__input')), { what: 'the omnibar input to have focus' });
    await app.type('overlay', text);
    await app.poll(async () => (await app.inOverlay(() => (document.querySelector('.Omnibar__input') as HTMLInputElement).value)) === text, { what: 'the typed text' });
    await app.press('overlay', 'Enter');
  }

  test('a typed URL opens in a new tab (⌘T)', async () => {
    const count = (await app.state()).tabs.length;
    await typeInOmnibar('tab.new', server.url('/p/typed'));
    const s = await app.waitFor((ctx, count) => ctx.state().tabs.length === count + 1 && ctx.state(), {}, count);
    assert.equal(await app.waitForLoad(s.activeTabId!), server.url('/p/typed'));
    assert.equal(await mode(), 'hidden');
  });

  test('a typed URL opens in the current tab (⌘L)', async () => {
    const t = await app.openTab(server.url('/p/before'));
    await typeInOmnibar('page.openUrl', server.url('/p/after'));
    await app.poll(async () => (await app.eval((ctx, t) => ctx.wc(t)?.getURL(), t)) === server.url('/p/after'), { what: 'the tab to navigate' });
    assert.equal((await app.state()).activeTabId, t);
  });

  test('browser:// pages: by name below the Search row, by address first, which Enter opens', async () => {
    /** The rows' titles and second lines, in order. */
    const rows = () => app.inOverlay(() => Array.from(document.querySelectorAll('.Omnibar__suggestion')).map((li) =>
      [li.querySelector('.Omnibar__suggestion-title')?.textContent ?? '', li.querySelector('.Omnibar__suggestion-url')?.textContent ?? '']));
    const typed = async (text: string) => {
      await app.inOverlay(() => {
        const input = document.querySelector<HTMLInputElement>('.Omnibar__input')!;
        input.value = '';
        input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
      });
      await app.type('overlay', text);
      await app.poll(async () => (await app.inOverlay(() => document.querySelector<HTMLInputElement>('.Omnibar__input')!.value)) === text, { what: 'the typed text' });
    };

    await app.command('tab.new');
    await overlayHas('.Omnibar__input');
    await typed('sett');
    await app.poll(async () => (await rows())[1]?.[0] === 'Settings', { what: 'Settings below the Search row' });
    assert.deepEqual((await rows()).slice(0, 2), [['Search "sett"', ''], ['Settings', 'browser://settings']]);

    await typed('browser://');
    await app.poll(async () => (await rows()).filter(([, url]) => url.startsWith('browser://')).length === 4, { what: 'every page' });
    assert.equal((await rows())[0][0], 'Search "browser://"');

    await typed('browser://do');
    await app.poll(async () => (await rows())[0]?.[0] === 'Downloads', { what: 'Downloads first' });
    await app.press('overlay', 'Enter');
    await app.poll(async () => {
      const s = await app.state();
      return s.tabs.find((t) => t.id === s.activeTabId)?.url === 'browser://downloads';
    }, { what: 'browser://downloads in front' });
  });

  test('text that is no address searches with the default engine', async () => {
    await typeInOmnibar('tab.new', 'hello world');
    const s = await app.waitFor((ctx) => {
      const url = ctx.activeWc()?.getURL() ?? '';
      return url.includes('/search') && ctx.state();
    }, { what: 'the search page' });
    const url = new URL(await app.waitForLoad(s.activeTabId!));
    assert.equal(url.searchParams.get('q'), 'hello world');
  });

  test('mailto: goes to the system\'s mail app; no tab opens or changes', async () => {
    // The app is stubbed: the test records what would have opened.
    await app.eval((ctx) => {
      const g = globalThis as any;
      g.__opened = [];
      g.__openExternal ??= ctx.electron.shell.openExternal;
      ctx.electron.shell.openExternal = async (url: string) => { g.__opened.push(url); };
    });
    try {
      const t = await app.openTab(server.url('/p/stays'));
      const before = await app.state();
      await typeInOmnibar('tab.new', 'mailto:someone@example.test?subject=hi');
      await app.waitFor(() => (globalThis as any).__opened.length > 0, { what: 'openExternal' });
      assert.deepEqual(await app.eval(() => (globalThis as any).__opened), ['mailto:someone@example.test?subject=hi']);
      assert.equal(await mode(), 'hidden');
      const after = await app.state();
      assert.deepEqual(after.openOrder, before.openOrder);
      assert.equal(after.activeTabId, t);
      assert.equal(await app.eval((ctx, t) => ctx.wc(t)?.getURL(), t), server.url('/p/stays'));
    } finally {
      await app.eval((ctx) => { ctx.electron.shell.openExternal = (globalThis as any).__openExternal; });
    }
  });

  test('about:blank opens in the current tab (⌘L)', async () => {
    const t = await app.openTab(server.url('/p/before'));
    await typeInOmnibar('page.openUrl', 'about:blank');
    await app.poll(async () => (await app.eval((ctx, t) => ctx.wc(t)?.getURL(), t)) === 'about:blank', { what: 'about:blank in the tab' });
  });

  test('a data: URL with spaces opens as a page', async () => {
    await typeInOmnibar('tab.new', 'data:text/html,<p id=x>hello world</p>');
    const s = await app.poll(async () => { const s = await app.state(); return s.tabs.length === 2 && s; }, { what: 'the new tab' });
    await app.waitForLoad(s.activeTabId!);
    assert.equal(await app.inTab(s.activeTabId!, () => document.getElementById('x')?.textContent), 'hello world');
  });

  test('an IPv6 address in brackets opens over http', async (t) => {
    const v6 = http.createServer((_, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<title>over v6</title>'); });
    const listening = await new Promise<boolean>((resolve) => { v6.once('error', () => resolve(false)); v6.listen(0, '::1', () => resolve(true)); });
    if (!listening) return t.skip('no ::1 on this machine');
    try {
      const { port } = v6.address() as AddressInfo;
      await typeInOmnibar('tab.new', `[::1]:${port}/v6`);
      const s = await app.poll(async () => { const s = await app.state(); return s.tabs.length === 2 && s; }, { what: 'the new tab' });
      assert.equal(await app.waitForLoad(s.activeTabId!), `http://[::1]:${port}/v6`);
      assert.equal(await app.inTab(s.activeTabId!, () => document.title), 'over v6');
    } finally {
      v6.close();
    }
  });
});

describe('find in page', () => {
  const find = (query: string, opts = { regex: false, caseSensitive: false }) =>
    app.inOverlay((q, o) => (window as any).browserAPI.findQuery(q, o), query, opts);

  test('counts matches, case-insensitively by default, and steps through them', async () => {
    await app.openTab(server.url('/needles'));
    await app.command('page.find');
    const r = await find('needle');
    assert.equal(r.count, 3);
    assert.equal(r.active, 1);
    const next = await app.inOverlay(() => (window as any).browserAPI.findStep(1));
    assert.equal(next.active, 2);
    const back = await app.inOverlay(() => (window as any).browserAPI.findStep(-1));
    assert.equal(back.active, 1);
    // Back from the first match wraps to the last, and forward from there to the first.
    await app.inOverlay(() => (window as any).browserAPI.findStep(-1));
    assert.equal((await app.inOverlay(() => (window as any).browserAPI.findStep(1))).active, 1);
  });

  test('case-sensitive and regex queries', async () => {
    await app.openTab(server.url('/needles'));
    await app.command('page.find');
    assert.equal((await find('Needle', { regex: false, caseSensitive: true })).count, 1);
    assert.equal((await find('needle (one|three)', { regex: true, caseSensitive: false })).count, 2);
    const bad = await find('needle (', { regex: true, caseSensitive: false });
    assert.equal(bad.count, 0);
    assert.ok(bad.error, 'a regex that does not compile says why');
  });

  test('no match', async () => {
    await app.openTab(server.url('/needles'));
    await app.command('page.find');
    const r = await find('absent');
    assert.deepEqual([r.count, r.active], [0, 0]);
  });
});

describe('reassigned hotkeys', () => {
  const set = (id: string, keys: string | null) => app.inOverlay((id, keys) => (window as any).browserAPI.keyBindingSet(id, keys), id, keys);
  const reset = (id?: string) => app.inOverlay((id) => (window as any).browserAPI.keyBindingReset(id), id);
  /** The accelerator of the application menu's item `label`. */
  const menuKeys = (label: string) => app.eval((ctx, label) => {
    const walk = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const item of items) {
        if (item.label === label) return item;
        const found = item.submenu && walk(item.submenu.items);
        if (found) return found;
      }
    };
    const item = walk(ctx.electron.Menu.getApplicationMenu()!.items);
    return item ? item.accelerator ?? null : 'no such item';
  }, label);

  after(() => reset());

  test('new keys bind the menu item and are saved; reset puts the default back', async () => {
    assert.deepEqual(await set('view.history', 'F6'), { ok: true });
    assert.equal(await menuKeys('History'), 'F6');
    assert.equal(app.readProfileJson('keybindings.json')['view.history'], 'F6');
    await reset('view.history');
    assert.notEqual(await menuKeys('History'), 'F6');
    assert.equal(app.readProfileJson('keybindings.json')['view.history'], undefined);
  });

  test('keys another command has move over and say whose they were', async () => {
    const r = await set('view.history', 'CmdOrCtrl+T');
    assert.equal(r.ok, true);
    assert.equal(r.tookFrom, 'tab.new');
    assert.equal(await menuKeys('New Tab'), null);
    // Resetting New Tab takes its keys back.
    const back = await reset('tab.new');
    assert.equal(back.tookFrom, 'view.history');
    assert.equal(await menuKeys('New Tab'), 'CmdOrCtrl+T');
  });

  test('keys of the overlays and the Edit menu are refused, and so are keys without a modifier', async () => {
    const copy = await set('view.history', 'CmdOrCtrl+C');
    assert.equal(copy.ok, false);
    assert.equal(copy.error, 'reserved');
    assert.deepEqual(await set('view.history', 'K'), { ok: false, error: 'modifier' });
  });
});
