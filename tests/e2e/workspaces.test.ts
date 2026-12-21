/**
 * Tabs across windows: ids unique across the app (docs/architecture/tabs.md), the ⌘⇧T stack
 * across restarts and windows, moving tabs between windows, and spaces (docs/architecture/spaces.md).
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { launch, type App } from './lib/app.ts';
import { TestServer } from './lib/server.ts';

let server: TestServer;
/** Instances still running when a test fails: `after` takes them down. */
const running = new Set<App>();

async function start(opts?: Parameters<typeof launch>[0]): Promise<App> {
  const app = await launch(opts);
  running.add(app);
  return app;
}

async function quit(app: App) {
  running.delete(app);
  await app.quit();
}

before(async () => {
  server = await new TestServer().start();
});

after(async () => {
  for (const app of running) await app.kill();
  await server?.stop();
});

const bounds = (x: number) => ({ x, y: 80, width: 800, height: 600 });

describe('tab ids', () => {
  test('windows of an older session that share ids get new ones, openers included', async () => {
    // Ids were counted per window: both windows have tab-0 and tab-1.
    const window = (name: string, x: number) => ({
      tabs: [
        { id: 'tab-0', url: server.url(`/p/${name}0`), title: `${name}0` },
        { id: 'tab-1', url: server.url(`/p/${name}1`), title: `${name}1`, openerId: 'tab-0' },
      ],
      openOrder: ['tab-0', 'tab-1'],
      switchHistory: ['tab-1', 'tab-0'],
      activeTabId: 'tab-1',
      bounds: bounds(x),
    });
    const app = await start({ session: { windows: [window('a', 0), window('b', 400)] } });
    await app.waitFor((ctx) => ctx.windows().length === 2, { what: 'both windows' });
    const [a, b] = [await app.state(0), await app.state(1)];

    assert.deepEqual(a.openOrder, ['tab-0', 'tab-1'], 'the first window keeps its ids');
    const ids = [...a.tabs, ...b.tabs].map((t) => t.id);
    assert.equal(new Set(ids).size, 4, `ids are unique: ${ids}`);
    const [b0, b1] = b.openOrder;
    assert.deepEqual(b.tabs.map((t) => t.url), [server.url('/p/b0'), server.url('/p/b1')]);
    assert.deepEqual(b.switchHistory, [b1, b0]);
    assert.equal(b.activeTabId, b1);
    assert.equal(b.tabs.find((t) => t.id === b1)!.openerId, b0, 'the opener is renamed with its tab');
    assert.equal(await app.waitForLoad(b1, 1), server.url('/p/b1'));

    // A new tab gets an id no window has.
    const c = await app.openTab(server.url('/p/c'), 1);
    assert.ok(!ids.includes(c), c);
    await quit(app);
  });
});

async function restart(app: App): Promise<App> {
  running.delete(app);
  const next = await app.restart();
  running.add(next);
  return next;
}

/** Opens a window with ⌘N and waits for its first tab; returns its index. */
async function newWindow(app: App): Promise<number> {
  const before = await app.eval((ctx) => ctx.windows().length);
  await app.command('window.new');
  await app.waitFor((ctx, n) => !!ctx.windows()[n] && !ctx.overlay(n).isLoading() && ctx.activeId(n) !== null, { what: 'the new window' }, before);
  return before;
}

const closedStack = (app: App) => app.readProfileJson<Array<{ kind: string; url?: string; window?: { tabs: unknown[] } }>>('closed-tabs.json') ?? [];

describe('⌘⇧T across restarts', () => {
  test('a closed tab comes back after a restart, with its history', async () => {
    let app = await start();
    const t = await app.openTab(server.url('/p/first'));
    await app.eval((ctx, t, url) => ctx.wc(t)!.loadURL(url), t, server.url('/p/second'));
    await app.waitForLoad(t);
    await app.eval((ctx, t) => ctx.mgr().closeTab(t), t);
    app = await restart(app);

    assert.deepEqual(closedStack(app).map((e) => e.url), [server.url('/p/second')], 'the quit itself recorded nothing');
    await app.command('tab.reopenClosed');
    const id = await app.waitFor((ctx, url) => ctx.state().tabs.find((tab) => tab.url === url)?.id, {}, server.url('/p/second'));
    assert.equal(await app.waitForLoad(id), server.url('/p/second'));
    const history = await app.eval((ctx, id) => ctx.wc(id)!.navigationHistory.getAllEntries().map((e) => e.url), id);
    assert.deepEqual(history, [server.url('/p/first'), server.url('/p/second')]);
    await app.poll(() => closedStack(app).length === 0, { what: 'closed-tabs.json emptied' });
    assert.equal(await app.eval((ctx) => ctx.mgr().reopenClosedTab()), false);
    await quit(app);
  });

  test('a closed window comes back after a restart as a window', async () => {
    let app = await start();
    const w2 = await newWindow(app);
    const a = await app.openTab(server.url('/p/wa'), w2);
    const b = await app.openTab(server.url('/p/wb'), w2);
    const closed = await app.state(w2);
    await app.eval((ctx, w2) => ctx.win(w2).close(), w2);
    await app.waitFor((ctx) => ctx.windows().length === 1);
    app = await restart(app);

    assert.equal(await app.eval((ctx) => ctx.windows().length), 1, 'the session has one window');
    assert.deepEqual(closedStack(app).map((e) => e.kind), ['window']);
    // New tabs of this run never take the closed window's ids.
    const c = await app.openTab(server.url('/p/c'));
    assert.ok(!closed.openOrder.includes(c), c);

    await app.command('tab.reopenClosed');
    const back = await app.waitFor((ctx) => ctx.windows().length === 2 && ctx.state(1), { what: 'the window back' });
    assert.deepEqual(back.openOrder, closed.openOrder);
    assert.equal(back.activeTabId, b);
    assert.equal(await app.waitForLoad(b, 1), server.url('/p/wb'));
    assert.ok(back.openOrder.includes(a));
    await quit(app);
  });

  test('a window of internal pages only is not kept', async () => {
    const app = await start();
    const w2 = await newWindow(app);
    await app.eval((ctx, w2) => ctx.win(w2).close(), w2);
    await app.waitFor((ctx) => ctx.windows().length === 1);
    assert.equal(await app.eval((ctx) => ctx.mgr().reopenClosedTab()), false);
    await quit(app);
  });

  test('clearDataOnExit empties the stack', async () => {
    const app = await start({ settings: { clearDataOnExit: true } });
    const t = await app.openTab(server.url('/p/secret'));
    await app.eval((ctx, t) => ctx.mgr().closeTab(t), t);
    app.keepProfile = true;
    await quit(app);
    try {
      assert.deepEqual(closedStack(app), []);
    } finally {
      fs.rmSync(app.profile, { recursive: true, force: true });
    }
  });
});

describe('moving a tab to another window', () => {
  test('Move Tab to Other Window takes the page as it is, and its events follow it', async () => {
    const app = await start();
    const a = await app.openTab(server.url('/p/one'));
    await app.eval((ctx, a, url) => ctx.wc(a)!.loadURL(url), a, server.url('/p/two'));
    await app.waitForLoad(a);
    await app.eval((ctx, a) => ctx.inPage(ctx.wc(a)!, () => { (window as any).marker = 42; }), a);
    const before = await app.eval((ctx, a) => ctx.wc(a)!.id, a);
    const w2 = await newWindow(app);
    const home2 = (await app.state(w2)).activeTabId!;

    // From window 1: the window in front before it is window 2.
    await app.eval((ctx) => ctx.win(0).focus());
    await app.command('tab.moveToWindow', 0);
    const moved = await app.waitFor((ctx, a, w2) => ctx.state(w2).activeTabId === a && ctx.state(w2), { what: 'the tab in window 2' }, a, w2);
    assert.deepEqual(moved.openOrder, [home2, a], 'last in open order');
    assert.ok(!(await app.state(0)).openOrder.includes(a), 'gone from window 1');
    assert.notEqual((await app.state(0)).activeTabId, null, 'window 1 shows another tab');

    const page = await app.eval((ctx, a, w2) => {
      const wc = ctx.wc(a, w2)!;
      return {
        id: wc.id,
        window: ctx.electron.BrowserWindow.fromWebContents(wc)?.id === ctx.win(w2).id,
        inView: ctx.win(w2).contentView.children.includes(ctx.tab(a, w2).view),
        history: wc.navigationHistory.getAllEntries().map((e) => e.url),
      };
    }, a, w2);
    assert.deepEqual(page, { id: before, window: true, inView: true, history: [server.url('/p/one'), server.url('/p/two')] });
    assert.equal(await app.eval((ctx, a, w2) => ctx.inPage(ctx.wc(a, w2)!, () => (window as any).marker), a, w2), 42, 'not reloaded');

    // The page's handlers now update window 2: its title, and a window.open of the page.
    await app.eval((ctx, a, w2) => ctx.inPage(ctx.wc(a, w2)!, () => { document.title = 'renamed'; }), a, w2);
    await app.waitFor((ctx, a, w2) => ctx.state(w2).tabs.find((t) => t.id === a)?.title === 'renamed', { what: 'the title in window 2' }, a, w2);
    await app.eval((ctx, a, w2, url) => ctx.inPage(ctx.wc(a, w2)!, (url: string) => { window.open(url); }, url), a, w2, server.url('/p/popup'));
    const popup = await app.waitFor((ctx, w2) => ctx.state(w2).tabs.length === 3 && ctx.state(w2).activeTabId, { what: 'the popup in window 2' }, w2);
    assert.equal((await app.state(w2)).tabs.find((t) => t.id === popup)!.openerId, a);
    assert.equal((await app.state(0)).tabs.length, 1, 'window 1 has only its home tab');
    await quit(app);
  });

  test('Move Tab to New Window, and the last tab of a window takes its window with it', async () => {
    const app = await start();
    const a = await app.openTab(server.url('/p/alone'));
    await app.command('tab.moveToNewWindow');
    const w2 = await app.waitFor((ctx) => ctx.windows().length === 2 && 1, { what: 'a new window' });
    await app.waitFor((ctx, w2) => !ctx.overlay(w2).isLoading(), { what: 'its overlay' }, w2);
    const s2 = await app.state(w2);
    assert.deepEqual(s2.openOrder, [a], 'no home tab of its own');
    assert.equal(s2.activeTabId, a);

    // A window's only tab has nowhere new to go.
    await app.command('tab.moveToNewWindow', w2);
    await app.waitForToast('only tab', w2);
    assert.equal(await app.eval((ctx) => ctx.windows().length), 2);

    // Moved back, it leaves its window empty, and the window closes; ⌘⇧T has nothing.
    await app.command('tab.moveToWindow', w2);
    await app.waitFor((ctx) => ctx.windows().length === 1, { what: 'the empty window closed' });
    assert.equal((await app.state(0)).activeTabId, a);
    assert.equal(await app.waitForLoad(a), server.url('/p/alone'));
    assert.equal(await app.eval((ctx) => ctx.mgr().reopenClosedTab()), false);
    await quit(app);
  });

  test('a tab asleep moves too, and loads in its new window', async () => {
    const app = await start();
    const a = await app.openTab(server.url('/p/sleeper'));
    await app.openTab(server.url('/p/front'));
    assert.equal(await app.eval((ctx, a) => ctx.mgr().sleepTab(a), a), true);
    const w2 = await newWindow(app);
    assert.equal(await app.eval((ctx, a, w2) => ctx.mgr(0).moveTabTo(ctx.mgr(w2), a), a, w2), true);
    assert.equal(await app.waitForLoad(a, w2), server.url('/p/sleeper'));
    assert.equal((await app.state(0)).tabs.some((t) => t.id === a), false);
    await quit(app);
  });
});

describe('a tab set in another window, or in none', () => {
  test('two windows swap their tab sets: pages move as they are, and each window acts on its new set', async () => {
    const app = await start();
    const a = await app.openTab(server.url('/p/a'));
    await app.eval((ctx, a) => ctx.inPage(ctx.wc(a)!, () => { (window as any).marker = 'a'; }), a);
    const w2 = await newWindow(app);
    const b = await app.openTab(server.url('/p/b'), w2);
    const ids = await app.eval((ctx, a, b) => ({ a: ctx.wc(a, 0)!.id, b: ctx.wc(b, 1)!.id }), a, b);

    await app.eval((ctx) => {
      const [w0, w1] = ctx.windows();
      const [m0, m1] = [ctx.managers.get(w0.id), ctx.managers.get(w1.id)];
      const [ui0, ui1] = [m0.uiView, m1.uiView];
      m0.detach();
      m1.detach();
      m0.attachTo(w1, ui1);
      m1.attachTo(w0, ui0);
      ctx.managers.set(w0.id, m1);
      ctx.managers.set(w1.id, m0);
    });

    const where = await app.eval((ctx, a, b) => {
      const [w0, w1] = ctx.windows();
      const view = (id: string, i: number) => ctx.tab(id, i).view;
      return {
        aIn1: w1.contentView.children.includes(view(a, 1)) && !w0.contentView.children.includes(view(a, 1)),
        bIn0: w0.contentView.children.includes(view(b, 0)) && !w1.contentView.children.includes(view(b, 0)),
        aVisible: view(a, 1).getVisible(),
        bVisible: view(b, 0).getVisible(),
        aOwner: ctx.electron.BrowserWindow.fromWebContents(view(a, 1).webContents)?.id === w1.id,
        ids: { a: view(a, 1).webContents.id, b: view(b, 0).webContents.id },
      };
    }, a, b);
    assert.deepEqual(where, { aIn1: true, bIn0: true, aVisible: true, bVisible: true, aOwner: true, ids });
    assert.equal(await app.eval((ctx, a) => ctx.inPage(ctx.wc(a, 1)!, () => (window as any).marker), a), 'a', 'not reloaded');

    // The page's events reach its tab set in its new window, and the window's overlay acts on it.
    await app.eval((ctx, a) => ctx.inPage(ctx.wc(a, 1)!, () => { document.title = 'moved'; }), a);
    await app.waitFor((ctx, a) => ctx.state(1).tabs.find((t) => t.id === a)?.title === 'moved', { what: 'the title' }, a);
    await app.command('tab.switch', 1);
    await app.waitFor((ctx) => ctx.uiMode(1) === 'tab-switcher' && ctx.uiMode(0) === 'hidden', { what: 'the switcher in window 2' });
    await app.eval((ctx) => ctx.mgr(1).hideUi());
    await quit(app);
  });

  test('a tab set no window shows touches no window, and shows what happened once attached again', async () => {
    const app = await start();
    const w2 = await newWindow(app);
    const b = await app.openTab(server.url('/p/b'), w2);
    // Its window keeps the overlay aside for the test, as main.ts will for a window between two sets.
    const windowId = await app.eval((ctx, w2) => {
      const w = ctx.win(w2);
      const m = ctx.managers.get(w.id);
      (globalThis as any).__e2eUi = m.uiView;
      m.detach();
      return w.id;
    }, w2);
    const tabViewsIn = () => app.eval((ctx, wid) => {
      const w = ctx.electron.BrowserWindow.fromId(wid)!;
      return w.contentView.children.filter((v: any) => v.webContents && !v.webContents.isDestroyed() && v.webContents.getURL().includes('/p/')).length;
    }, windowId);
    assert.equal(await tabViewsIn(), 0, 'its tab views left the window');

    // Its page goes on: a new title, and a popup that becomes its active tab, out of any window.
    await app.eval((ctx, wid, b) => ctx.inPage(ctx.managers.get(wid).tabs.get(b).view.webContents, () => { document.title = 'hidden title'; }), windowId, b);
    await app.eval((ctx, wid, b, url) => ctx.inPage(ctx.managers.get(wid).tabs.get(b).view.webContents, (url: string) => { window.open(url); }, url), windowId, b, server.url('/p/popup'));
    const popup = await app.waitFor((ctx, wid, b) => {
      const s = ctx.managers.get(wid).getState();
      return s.tabs.length === 3 && s.activeTabId !== b && s.activeTabId;
    }, { what: 'the popup as the active tab' }, windowId, b);
    assert.equal(await tabViewsIn(), 0, 'nothing went into the window');
    assert.ok((await app.eval((ctx, wid) => ctx.managers.get(wid).getState().tabs.map((t: any) => t.title), windowId)).includes('hidden title'));
    assert.equal(await app.eval((ctx) => ctx.state(0).tabs.length), 1, 'window 1 untouched');
    // What needs a window does nothing without one; the active tab may sleep.
    await app.eval((ctx, wid) => {
      const m = ctx.managers.get(wid);
      m.showToast('nowhere');
      m.updateBounds();
      m.broadcastTabsUpdate();
    }, windowId);
    assert.equal(await app.eval((ctx, wid, b) => ctx.managers.get(wid).sleepTab(b), windowId, b), true, 'a hidden tab sleeps');

    await app.eval((ctx, wid) => ctx.managers.get(wid).attachTo(ctx.electron.BrowserWindow.fromId(wid)!, (globalThis as any).__e2eUi), windowId);
    const shown = await app.eval((ctx, wid, popup) => {
      const w = ctx.electron.BrowserWindow.fromId(wid)!;
      const view = ctx.managers.get(wid).tabs.get(popup).view;
      return { inWindow: w.contentView.children.includes(view), visible: view.getVisible(), owner: ctx.electron.BrowserWindow.fromWebContents(view.webContents)?.id === wid };
    }, windowId, popup);
    assert.deepEqual(shown, { inWindow: true, visible: true, owner: true });
    await app.command('tab.switch', w2);
    await app.waitFor((ctx, w2) => ctx.uiMode(w2) === 'tab-switcher', { what: 'its overlay again' }, w2);
    await quit(app);
  });
});

interface SpaceRow { id: string; name?: string; window: number; urls: string[] }

/** Every space in order: its id and name, the index of the window that shows it (-1: none), its tabs' addresses. */
const spaceList = (app: App): Promise<SpaceRow[]> => app.eval((ctx) => (globalThis as any).__sygnE2E.spaces().map((s: any) => ({
  id: s.space.id,
  name: s.space.name,
  window: ctx.windows().indexOf(s.window()),
  urls: s.tabUrls(),
})));

/** The id of the space window `i` shows. */
const shownSpace = (app: App, i = 0) => app.eval((ctx, i) => ctx.mgr(i).space.id as string, i);

/** Runs New Space in window `i` and waits for its home page; returns the new space's id. */
async function newSpace(app: App, i = 0): Promise<string> {
  const before = await shownSpace(app, i);
  await app.command('space.new', i);
  return app.waitFor((ctx, i, before) => ctx.mgr(i).space.id !== before && ctx.activeId(i) !== null && ctx.mgr(i).space.id, { what: 'the new space' }, i, before);
}

describe('spaces', () => {
  test('New Space shows an empty space in the window; ⌃1 brings the first back, its page running on', async () => {
    const app = await start();
    const a = await app.openTab(server.url('/p/one'));
    await app.inTab(a, () => { (window as any).marker = 'one'; });
    const first = await shownSpace(app);
    const second = await newSpace(app);
    assert.deepEqual((await app.state()).tabs.map((t) => t.url), ['browser://home']);

    const hidden = await app.eval((ctx, first, a) => {
      const m = (globalThis as any).__sygnE2E.spaces().find((s: any) => s.space.id === first);
      const view = m.tabs.get(a).view;
      return { attached: m.isAttached(), inWindow: ctx.win().contentView.children.includes(view), visible: view.getVisible() };
    }, first, a);
    assert.deepEqual(hidden, { attached: false, inWindow: false, visible: false });
    assert.deepEqual((await spaceList(app)).map((s) => [s.id, s.window]), [[first, -1], [second, 0]]);

    await app.command('space.select1');
    await app.waitFor((ctx, first) => ctx.mgr().space.id === first, { what: 'the first space back' }, first);
    assert.equal(await app.eval((ctx) => ctx.activeId()), a);
    assert.equal(await app.inTab(a, () => (window as any).marker), 'one', 'not reloaded');
    assert.deepEqual((await spaceList(app)).map((s) => s.id), [first], 'the unnamed space with only browser://home went');

    await app.command('space.select2');
    await app.waitForToast('No space 2');
    await quit(app);
  });

  test('choosing a space another window shows brings that window to the front and moves nothing', async () => {
    const app = await start();
    const w2 = await newWindow(app);
    await app.openTab(server.url('/p/b'), w2);
    const before = await spaceList(app);
    assert.deepEqual(before.map((s) => s.window), [0, 1]);
    // Window focus is the OS's to give: the call is what is checked.
    await app.eval((ctx, w2) => {
      const w = ctx.win(w2);
      w.focus = () => { (globalThis as any).__e2eFocused = w.id; };
    }, w2);
    await app.command('space.select2', 0);
    assert.equal(await app.eval((ctx, w2) => (globalThis as any).__e2eFocused === ctx.win(w2).id, w2), true);
    assert.deepEqual(await spaceList(app), before);
    await quit(app);
  });

  test('closing a window: a named space stays, asleep; an unnamed one goes to ⌘⇧T with its window', async () => {
    const app = await start();
    const first = await shownSpace(app);
    let w = await newWindow(app);
    const n = await app.openTab(server.url('/p/named'), w);
    const named = await app.eval((ctx, w) => { const m = ctx.mgr(w); m.space.name = 'Work'; return m.space.id as string; }, w);
    await app.eval((ctx, w) => ctx.win(w).close(), w);
    await app.waitFor((ctx) => ctx.windows().length === 1);
    const kept = await app.eval((ctx, named) => {
      const m = (globalThis as any).__sygnE2E.spaces().find((s: any) => s.space.id === named);
      return m && { attached: m.isAttached(), urls: m.tabUrls(), views: [...m.tabs.values()].filter((t: any) => t.view).length };
    }, named);
    assert.deepEqual(kept, { attached: false, urls: ['browser://home', server.url('/p/named')], views: 0 });

    w = await newWindow(app);
    await app.openTab(server.url('/p/unnamed'), w);
    const unnamed = await shownSpace(app, w);
    await app.eval((ctx, w) => ctx.win(w).close(), w);
    await app.waitFor((ctx) => ctx.windows().length === 1);
    // Only the unnamed space's window: the named one recorded nothing.
    const stack = await app.poll(() => { const s = closedStack(app); return s.length > 0 && s; }, { what: 'closed-tabs.json' });
    assert.deepEqual(stack.map((e) => [e.kind, (e.window as any)?.id]), [['window', unnamed]]);
    assert.deepEqual((await spaceList(app)).map((s) => s.id), [first, named]);

    await app.command('tab.reopenClosed');
    assert.equal(await app.waitFor((ctx) => ctx.windows().length === 2 && ctx.mgr(1).space.id), unnamed, 'it comes back with its id');

    // ⌃2 in the first window: the named space, its tab loading again; the first space (only
    // browser://home) goes.
    await app.command('space.select2', 0);
    await app.waitFor((ctx, named) => ctx.mgr(0).space.id === named, { what: 'the named space' }, named);
    assert.equal(await app.waitForLoad(n, 0), server.url('/p/named'));
    assert.deepEqual((await spaceList(app)).map((s) => [s.id, s.window]), [[named, 0], [unnamed, 1]]);
    await quit(app);
  });

  test('across a restart: each window shows its space, and a named space no window shows comes back asleep', async () => {
    let app = await start();
    const a = await app.openTab(server.url('/p/a'));
    const first = await app.eval((ctx) => { const m = ctx.mgr(); m.space.name = 'Main'; m.space.icon = '🏠'; return m.space.id as string; });
    const second = await newSpace(app);
    const b = await app.openTab(server.url('/p/b'));
    app = await restart(app);

    const saved = app.readProfileJson<{ spaces: Array<{ id: string; name?: string; icon?: string }>; windows: Array<{ spaceId: string }> }>('session.json')!;
    assert.deepEqual(saved.spaces.map((s) => [s.id, s.name, s.icon]), [[first, 'Main', '🏠'], [second, undefined, undefined]]);
    assert.deepEqual(saved.windows.map((w) => w.spaceId), [second]);

    assert.equal(await shownSpace(app), second);
    assert.equal(await app.waitForLoad(b), server.url('/p/b'));
    const list = await spaceList(app);
    assert.deepEqual(list.map((s) => [s.id, s.name, s.window]), [[first, 'Main', -1], [second, undefined, 0]]);
    assert.equal(await app.eval((ctx, first) => [...(globalThis as any).__sygnE2E.spaces().find((s: any) => s.space.id === first).tabs.values()].some((t: any) => t.view), first), false, 'asleep');

    await app.command('space.select1');
    assert.equal(await app.waitForLoad(a), server.url('/p/a'));
    assert.deepEqual((await spaceList(app)).map((s) => s.id), [first, second], 'the space left keeps its page');
    await quit(app);
  });

  test('a tab kept awake stays in the window, visible under the next space, and follows its size', async () => {
    const app = await start();
    const k = await app.openTab(server.url('/p/awake'));
    await app.eval((ctx, k) => ctx.mgr().setKeepAwake(k, true), k);
    const other = await app.openTab(server.url('/p/other'));
    const first = await shownSpace(app);
    await newSpace(app);

    const parked = () => app.eval((ctx, first, k, other) => {
      const m = (globalThis as any).__sygnE2E.spaces().find((s: any) => s.space.id === first);
      const [kv, ov] = [m.tabs.get(k).view, m.tabs.get(other).view];
      const children = ctx.win().contentView.children;
      const front = ctx.tab(ctx.activeId()!).view;
      return {
        kept: { inWindow: children.includes(kv), visible: kv.getVisible(), under: children.indexOf(kv) < children.indexOf(front) },
        other: { inWindow: children.includes(ov), visible: ov.getVisible() },
        sameBounds: JSON.stringify(kv.getBounds()) === JSON.stringify(front.getBounds()),
      };
    }, first, k, other);
    assert.deepEqual(await parked(), {
      kept: { inWindow: true, visible: true, under: true },
      other: { inWindow: false, visible: false },
      sameBounds: true,
    });
    const visibility = await app.eval((ctx, first, k) => (globalThis as any).__sygnE2E.spaces().find((s: any) => s.space.id === first).tabs.get(k).view.webContents.executeJavaScript('document.visibilityState'), first, k);
    assert.equal(visibility, 'visible', 'the page reads visible');

    await app.eval((ctx) => { const b = ctx.win().getBounds(); ctx.win().setBounds({ ...b, width: b.width - 100, height: b.height - 50 }); });
    await app.waitFor((ctx, first, k) => {
      const kv = (globalThis as any).__sygnE2E.spaces().find((s: any) => s.space.id === first).tabs.get(k).view;
      return JSON.stringify(kv.getBounds()) === JSON.stringify(ctx.tab(ctx.activeId()!).view.getBounds());
    }, { what: 'the kept tab resized with the window' }, first, k);

    await app.command('space.select1');
    await app.waitFor((ctx, first) => ctx.mgr().space.id === first, { what: 'the first space back' }, first);
    assert.equal(await app.eval((ctx, k) => ctx.tab(k).view.getVisible(), k), true);
    assert.equal(await app.eval((ctx) => ctx.activeId()), other);
    await quit(app);
  });

  test('the task manager opens a tab of a space no window shows in its own window', async () => {
    const app = await start();
    const a = await app.openTab(server.url('/p/a'));
    const first = await shownSpace(app);
    await newSpace(app);
    await app.inOverlay((a) => (window as any).browserAPI.tasksOpen(a), a);
    await app.waitFor((ctx, first) => ctx.mgr().space.id === first, { what: 'its space in the window' }, first);
    assert.equal(await app.eval((ctx) => ctx.activeId()), a);
    await quit(app);
  });
});

/** Opens ⌘P in window 0 and waits for its row of spaces; returns the row's space ids. */
async function openSwitcherRow(app: App): Promise<string[]> {
  await app.command('tab.switch');
  return app.poll(async () => {
    const ids = await app.inOverlay(() => Array.from(document.querySelectorAll<HTMLElement>('.SpaceBar [data-space-id]')).map((b) => b.dataset.spaceId!));
    return ids.length > 0 && ids;
  }, { what: 'the row of spaces' });
}

/** The tab ids the open switcher lists. */
const switcherRows = (app: App) => app.inOverlay(() => Array.from(document.querySelectorAll<HTMLElement>('.TabSwitcher__item[data-tab-id]')).map((li) => li.dataset.tabId!));

/**
 * Drags with trusted mouse input in window 0's overlay, from the centre of `from` to the centre of
 * `to`; `over` runs before the button is let go.
 */
async function dragInOverlay(app: App, from: string, to: string, over?: () => Promise<void>) {
  const [p, q] = await app.inOverlay((sels) => sels.map((sel) => {
    const r = document.querySelector(sel)!.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  }), [from, to]);
  await app.eval((ctx, p, q) => {
    const wc = ctx.overlay();
    const held = ['leftButtonDown'] as any;
    wc.sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y });
    wc.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 } as any);
    for (let i = 1; i <= 8; i++) {
      wc.sendInputEvent({ type: 'mouseMove', x: Math.round(p.x + ((q.x - p.x) * i) / 8), y: Math.round(p.y + ((q.y - p.y) * i) / 8), modifiers: held });
    }
  }, p, q);
  await over?.();
  await app.eval((ctx, q) => ctx.overlay().sendInputEvent({ type: 'mouseUp', x: q.x, y: q.y, button: 'left', clickCount: 1 } as any), q);
}

/** The tabs of space `id`, whether a window shows it or not. */
const tabsOfSpace = (app: App, id: string) => app.eval((_ctx, id) => {
  const m = (globalThis as any).__sygnE2E.spaces().find((s: any) => s.space.id === id);
  return { ids: [...m.tabs.keys()] as string[], active: m.activeTabId as string | null };
}, id);

describe('the row of spaces in the switcher', () => {
  test('a click on a space shows it in the window, the switcher open on its tabs; "+" makes a space and shows it', async () => {
    const app = await start();
    const a = await app.openTab(server.url('/p/a'));
    const first = await shownSpace(app);
    const second = await newSpace(app);
    const b = await app.openTab(server.url('/p/b'));

    assert.deepEqual(await openSwitcherRow(app), [first, second]);
    assert.ok((await switcherRows(app)).includes(b));
    await app.inOverlay((id) => document.querySelector<HTMLElement>(`[data-space-id="${id}"]`)!.click(), first);
    await app.waitFor((ctx, first) => ctx.mgr().space.id === first, { what: 'the first space' }, first);
    assert.equal(await app.eval((ctx) => ctx.uiMode()), 'tab-switcher', 'the switcher stays');
    await app.poll(async () => (await switcherRows(app)).includes(a), { what: "the first space's tabs listed" });
    assert.equal((await switcherRows(app)).includes(b), false);
    assert.equal(await app.inOverlay(() => document.querySelector('.SpaceBar__space.--current')?.getAttribute('data-space-id')), first);

    await app.inOverlay(() => document.querySelector<HTMLElement>('.SpaceBar__add')!.click());
    const third = await app.waitFor((ctx, ids) => !ids.includes(ctx.mgr().space.id) && ctx.activeId() && ctx.mgr().space.id, { what: 'a third space' }, [first, second]);
    assert.deepEqual((await app.state()).tabs.map((t) => t.url), ['browser://home']);
    assert.equal(await app.eval((ctx) => ctx.uiMode()), 'hidden', 'its new tab page, the switcher closed');
    assert.deepEqual((await spaceList(app)).map((s) => s.id), [first, second, third]);
    await quit(app);
  });

  test('naming a space in the row, typed; an icon keeps one emoji', async () => {
    const app = await start();
    await app.openTab(server.url('/p/a'));
    const id = await shownSpace(app);
    await openSwitcherRow(app);
    await app.inOverlay(() => document.querySelector<HTMLElement>('.SpaceBar__title')!.click());
    await app.poll(() => app.inOverlay(() => document.activeElement?.classList.contains('SpaceBar__name-input')), { what: 'the name field' });
    await app.type('overlay', 'Work');
    await app.press('overlay', 'Enter');
    await app.waitFor((ctx) => ctx.mgr().space.name === 'Work', { what: 'the name' });
    assert.equal(await app.eval((ctx) => ctx.uiMode()), 'tab-switcher', 'Enter in the editor is not the list\'s');
    await app.poll(() => app.inOverlay(() => document.querySelector('.SpaceBar__title')?.textContent === 'Work'), { what: 'the name in the row' });

    await app.inOverlay((id) => (window as any).browserAPI.spacesEdit(id, { icon: '👍🏽 and more' }), id);
    await app.waitFor((ctx) => ctx.mgr().space.icon === '👍🏽', { what: 'one emoji' });
    await app.poll(() => app.inOverlay(() => document.querySelector('.SpaceBar__space.--current .SpaceBar__emoji')?.textContent === '👍🏽'), { what: 'the emoji in the row' });
    // An empty name makes it unnamed again.
    await app.inOverlay((id) => (window as any).browserAPI.spacesEdit(id, { name: '  ' }), id);
    await app.waitFor((ctx) => ctx.mgr().space.name === undefined, { what: 'unnamed' });
    await quit(app);
  });

  test('deleting the space a window shows: the next one shows, and ⌘⇧T brings it back into the window', async () => {
    const app = await start();
    const first = await shownSpace(app);
    await app.openTab(server.url('/p/a'));
    const second = await newSpace(app);
    const b = await app.openTab(server.url('/p/b'));
    await app.eval((ctx) => { ctx.mgr().space.name = 'Gone'; });
    await openSwitcherRow(app);

    await app.inOverlay((id) => (window as any).browserAPI.spacesDelete(id), second);
    await app.waitFor((ctx, first) => ctx.mgr().space.id === first, { what: 'the other space shown' }, first);
    assert.deepEqual((await spaceList(app)).map((s) => s.id), [first]);
    await app.waitForToast('Deleted Gone');
    const stack = await app.poll(() => { const s = closedStack(app); return s.length > 0 && s; }, { what: 'closed-tabs.json' });
    assert.deepEqual(stack.map((e) => e.kind), ['space']);

    await app.command('tab.reopenClosed');
    await app.waitFor((ctx, second) => ctx.mgr().space.id === second, { what: 'the space back in the window' }, second);
    assert.equal(await app.eval((ctx) => ctx.mgr().space.name), 'Gone');
    assert.equal(await app.waitForLoad(b), server.url('/p/b'));
    assert.deepEqual((await spaceList(app)).map((s) => s.id), [first, second]);
    await quit(app);
  });

  test('a space another window shows is marked; a click on it closes this switcher and brings that window to the front', async () => {
    const app = await start();
    await app.openTab(server.url('/p/a'));
    await newSpace(app);
    await app.openTab(server.url('/p/b'));
    const w2 = await newWindow(app);
    await app.openTab(server.url('/p/c'), w2);
    const ids = await openSwitcherRow(app);
    assert.equal(ids.length, 3);
    const marks = await app.inOverlay(() => Array.from(document.querySelectorAll('.SpaceBar__space')).map((b) => !!b.querySelector('.SpaceBar__elsewhere')));
    assert.deepEqual(marks, [false, false, true]);

    // Window focus is the OS's to give: the call is what is checked.
    await app.eval((ctx, w2) => {
      const w = ctx.win(w2);
      w.focus = () => { (globalThis as any).__e2eFocused = w.id; };
    }, w2);
    const before = await spaceList(app);
    await app.inOverlay((id) => document.querySelector<HTMLElement>(`[data-space-id="${id}"]`)!.click(), ids[2]);
    await app.waitFor((ctx, w2) => (globalThis as any).__e2eFocused === ctx.win(w2).id, { what: 'the other window called to the front' }, w2);
    assert.equal(await app.eval((ctx) => ctx.uiMode()), 'hidden');
    assert.deepEqual(await spaceList(app), before, 'nothing moved');
    await quit(app);
  });

  test('an icon dragged along the row reorders the spaces, and ⌃1 – ⌃9 follow; the drag is no click', async () => {
    const app = await start();
    await app.openTab(server.url('/p/a'));
    const a = await shownSpace(app);
    const b = await newSpace(app);
    await app.openTab(server.url('/p/b'));
    const c = await newSpace(app);
    await app.openTab(server.url('/p/c'));
    await app.command('space.select2');
    await app.waitFor((ctx, b) => ctx.mgr().space.id === b, { what: 'the second space' }, b);
    assert.deepEqual(await openSwitcherRow(app), [a, b, c]);

    await dragInOverlay(app, `[data-space-id="${c}"]`, `[data-space-id="${a}"]`);
    await app.waitFor((ctx, want) => JSON.stringify((globalThis as any).__sygnE2E.spaces().map((s: any) => s.space.id)) === want, { what: 'the new order' }, JSON.stringify([c, a, b]));
    await app.poll(async () => {
      const ids = await app.inOverlay(() => Array.from(document.querySelectorAll<HTMLElement>('.SpaceBar [data-space-id]')).map((t) => t.dataset.spaceId!));
      return ids.join() === [c, a, b].join();
    }, { what: 'the row in the new order' });
    assert.equal(await shownSpace(app), b, 'no click: the window stays on its space');
    assert.equal(await app.eval((ctx) => ctx.uiMode()), 'tab-switcher');

    await app.command('space.select1');
    await app.waitFor((ctx, c) => ctx.mgr().space.id === c, { what: '⌃1: the space now first' }, c);
    await quit(app);
  });

  test('a tab row dropped on a space moves the tab there with its page; the switcher stays; the last tab leaves browser://home', async () => {
    const app = await start();
    await app.openTab(server.url('/p/a'));
    const first = await shownSpace(app);
    const second = await newSpace(app);
    const home = (await app.state()).tabs[0].id;
    const b = await app.openTab(server.url('/p/b'));
    await app.inTab(b, () => { (window as any).marker = 'b'; });
    await openSwitcherRow(app);

    // On the space the window shows: nothing happens.
    await dragInOverlay(app, `.TabSwitcher__item[data-tab-id="${b}"]`, `[data-space-id="${second}"]`);
    await new Promise((r) => setTimeout(r, 300));
    assert.ok((await tabsOfSpace(app, second)).ids.includes(b));

    const firstIds = (await tabsOfSpace(app, first)).ids;
    await dragInOverlay(app, `.TabSwitcher__item[data-tab-id="${b}"]`, `[data-space-id="${first}"]`, async () => {
      const lit = await app.poll(async () => {
        const ids = await app.inOverlay(() => Array.from(document.querySelectorAll<HTMLElement>('.SpaceBar__space.--drop')).map((t) => t.dataset.spaceId));
        return ids.length > 0 && ids;
      }, { what: 'the space lit as the drop target' });
      assert.deepEqual(lit, [first]);
    });
    await app.waitFor((ctx, b) => !ctx.mgr().tabs.has(b), { what: 'the tab gone from this space' }, b);
    assert.deepEqual(await tabsOfSpace(app, first), { ids: [...firstIds, b], active: b });
    assert.equal(await shownSpace(app), second, 'the window stays on its space');
    assert.equal(await app.eval((ctx) => ctx.uiMode()), 'tab-switcher', 'the switcher stays');
    assert.equal(await app.eval((ctx) => ctx.activeId()), home);
    await app.poll(async () => !(await switcherRows(app)).includes(b), { what: 'the row gone from the list' });
    await app.waitForToast('Moved to an unnamed space');
    const view = await app.eval((ctx, first, b) => {
      const v = (globalThis as any).__sygnE2E.spaces().find((s: any) => s.space.id === first).tabs.get(b).view;
      return { inWindow: ctx.win().contentView.children.includes(v), visible: v.getVisible() };
    }, first, b);
    assert.deepEqual(view, { inWindow: false, visible: false }, 'hidden with its space');

    // The last tab of the space: the window stays, on a new browser://home.
    await dragInOverlay(app, `.TabSwitcher__item[data-tab-id="${home}"]`, `[data-space-id="${first}"]`);
    await app.waitFor((ctx, home) => !ctx.mgr().tabs.has(home) && ctx.activeId() !== null, { what: 'a new home tab' }, home);
    assert.deepEqual((await app.state()).tabs.map((t) => t.url), ['browser://home']);
    assert.equal(await app.eval((ctx) => ctx.windows().length), 1);

    await app.command('space.select1');
    await app.waitFor((ctx, first) => ctx.mgr().space.id === first, { what: 'the first space' }, first);
    assert.equal(await app.eval((ctx) => ctx.activeId()), home, 'the tab moved last is in front');
    assert.equal(await app.inTab(b, () => (window as any).marker), 'b', 'not reloaded');
    await quit(app);
  });
});

describe('⌘P across spaces', () => {
  test("searching lists the other spaces' tabs below this one's, marked with their space; choosing one shows its space here", async () => {
    const app = await start();
    const a = await app.openTab(server.url('/p/alpha'));
    const first = await app.eval((ctx) => { const m = ctx.mgr(); m.space.name = 'Work'; m.space.icon = '💼'; return m.space.id as string; });
    await newSpace(app);
    const own = await app.openTab(server.url('/p/alphabet'));
    await openSwitcherRow(app);
    await app.type('overlay', 'alpha');
    await app.poll(async () => (await switcherRows(app)).includes(a), { what: "the other space's tab listed" });
    assert.deepEqual((await switcherRows(app)).slice(0, 2), [own, a], "this space's tab first");
    const label = await app.inOverlay((a) => document.querySelector(`.TabSwitcher__item[data-tab-id="${a}"] .TabSwitcher__item-space`)?.textContent, a);
    assert.equal(label, '💼 Work · ');
    const actions = await app.inOverlay((a) => Array.from(document.querySelectorAll(`.TabSwitcher__item[data-tab-id="${a}"] .TabSwitcher__item-action`)).map((b) => b.getAttribute('title')), a);
    assert.deepEqual(actions, ['Close tab in its space']);

    await app.press('overlay', 'Down');
    await app.press('overlay', 'Enter');
    await app.waitFor((ctx, first) => ctx.mgr().space.id === first, { what: 'its space in the window' }, first);
    assert.equal(await app.eval((ctx) => ctx.activeId()), a);
    await app.waitFor((ctx) => ctx.uiMode() === 'hidden', { what: 'the switcher closed' });
    await quit(app);
  });
});

describe('a space\'s colour', () => {
  /** The window's background, which the page border shows (pageBorder.ts), and the strip's --bg (titleBarPage.ts), pinned or auto-hiding. */
  const colours = (app: App) => app.eval(async (ctx) => {
    const win = ctx.win();
    const strips = [win.webContents, ...win.contentView.children.map((v: any) => v.webContents).filter((wc: any) => wc?.getURL().endsWith('#autohide'))];
    const bgs = await Promise.all(strips.map((wc: any) => wc.executeJavaScript(`document.documentElement.style.getPropertyValue('--bg')`).catch(() => '')));
    return { border: win.getBackgroundColor().toLowerCase(), strip: (bgs as string[]).find((bg) => bg) ?? '' };
  });

  test('the title bar and the page border take it, its icon is tinted; another space shows its own; it is kept in the session', async () => {
    const app = await start();
    await app.openTab(server.url('/p/a'));
    const first = await shownSpace(app);
    await app.inOverlay((id) => (window as any).browserAPI.spacesEdit(id, { color: '#3D7EDE' }), first);
    await app.waitFor((ctx) => ctx.mgr().space.color === '#3d7ede', { what: 'the colour, lower case' });
    await app.poll(async () => { const c = await colours(app); return c.border.endsWith('3d7ede') && c.strip === '#3d7ede'; }, { what: 'the border and the strip in the colour' });
    await app.poll(() => {
      const s = app.readProfileJson<{ spaces: Array<{ id: string; color?: string }> }>('session.json');
      return s?.spaces.find((x) => x.id === first)?.color === '#3d7ede';
    }, { what: 'the colour in session.json' });

    // A space without one: the settings' colours (the system grey by default).
    await newSpace(app);
    await app.poll(async () => { const c = await colours(app); return !c.border.endsWith('3d7ede') && c.strip === ''; }, { what: 'the settings\' colours' });
    await openSwitcherRow(app);
    const tile = await app.inOverlay((id) => {
      const el = document.querySelector<HTMLElement>(`[data-space-id="${id}"]`)!;
      return { colored: el.classList.contains('--colored'), color: el.style.getPropertyValue('--space-color') };
    }, first);
    assert.deepEqual(tile, { colored: true, color: '#3d7ede' });

    await app.inOverlay((id) => document.querySelector<HTMLElement>(`[data-space-id="${id}"]`)!.click(), first);
    await app.waitFor((ctx, first) => ctx.mgr().space.id === first, { what: 'the first space' }, first);
    await app.poll(async () => (await colours(app)).strip === '#3d7ede', { what: 'its colour back' });

    // Not a colour of #rrggbb, or empty: none.
    await app.inOverlay((id) => (window as any).browserAPI.spacesEdit(id, { color: 'red' }), first);
    await app.waitFor((ctx) => ctx.mgr().space.color === undefined, { what: 'no colour' });
    await app.poll(async () => (await colours(app)).strip === '', { what: 'the strip in the system colours' });
    await quit(app);
  });

  test('any colour from the editor\'s field: shown while picking, kept by Enter, put back by Escape, cleared by its ×', async () => {
    const app = await start();
    await app.openTab(server.url('/p/a'));
    await app.eval((ctx) => { ctx.mgr().space.color = '#45a362'; });
    const openEditor = async () => {
      await openSwitcherRow(app);
      await app.inOverlay(() => document.querySelector<HTMLElement>('.SpaceBar__title')!.click());
      await app.poll(() => app.inOverlay(() => document.activeElement?.classList.contains('SpaceBar__name-input')), { what: 'the editor' });
    };
    /** What the system's picker does: sets the field's value and fires input. */
    const pick = (hex: string) => app.inOverlay((hex) => {
      const input = document.querySelector<HTMLInputElement>('.SpaceBar__color-input')!;
      input.value = hex;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, hex);

    await openEditor();
    assert.equal(await app.inOverlay(() => document.querySelector<HTMLInputElement>('.SpaceBar__color-input')?.value), '#45a362');
    await pick('#123456');
    await app.waitFor((ctx) => ctx.mgr().space.color === '#123456', { what: 'the colour shown while the editor is open' });
    await app.poll(async () => (await colours(app)).strip === '#123456', { what: 'the strip in it' });
    await app.press('overlay', 'Escape');
    await app.waitFor((ctx) => ctx.mgr().space.color === '#45a362', { what: 'Escape: the colour before' });
    assert.equal(await app.eval((ctx) => ctx.uiMode()), 'tab-switcher', 'Escape closes the editor only');

    await app.press('overlay', 'Escape');
    await app.waitFor((ctx) => ctx.uiMode() === 'hidden');
    await openEditor();
    await pick('#abcdef');
    await app.press('overlay', 'Enter');
    await app.waitFor((ctx) => ctx.mgr().space.color === '#abcdef', { what: 'Enter keeps it' });
    await app.poll(() => app.inOverlay(() => document.querySelector<HTMLElement>('.SpaceBar__space.--current')?.style.getPropertyValue('--space-color') === '#abcdef'), { what: 'the icon tinted with it' });

    await app.inOverlay(() => document.querySelector<HTMLElement>('.SpaceBar__title')!.click());
    await app.poll(() => app.inOverlay(() => !!document.querySelector('.SpaceBar__color-clear')), { what: 'the × of the colour' });
    await app.inOverlay(() => document.querySelector<HTMLElement>('.SpaceBar__color-clear')!.click());
    await app.waitFor((ctx) => ctx.mgr().space.color === undefined, { what: 'no colour' });
    assert.equal(await app.inOverlay(() => document.querySelector('.SpaceBar__color')?.classList.contains('--none')), true);
    await app.press('overlay', 'Enter');
    await app.waitFor((ctx) => ctx.uiMode() === 'tab-switcher' && ctx.mgr().space.color === undefined, { what: 'saved without one' });
    await quit(app);
  });
});
