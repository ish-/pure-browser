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
