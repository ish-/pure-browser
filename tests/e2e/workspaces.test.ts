/**
 * Tabs across windows: ids unique across the app (docs/architecture/tabs.md), the ⌘⇧T stack
 * across restarts and windows.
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
