/**
 * Tabs across windows: ids unique across the app (docs/architecture/tabs.md), the ⌘⇧T stack
 * across restarts and windows.
 */
import assert from 'node:assert/strict';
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
