/**
 * Back and forward: Chromium's history, back to the opener, and back/forward across tabs
 * (docs/architecture/tabs.md#back-and-forward).
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { launch, type App } from './lib/app.ts';
import { TestServer } from './lib/server.ts';

let app: App;
let server: TestServer;
let home: string;

before(async () => {
  server = await new TestServer().start();
  server.route('/replace', `<!doctype html><title>replace</title><script>
    history.replaceState(null, '', '/replace?n=1');
    history.replaceState(null, '', '/replace?n=2');
  </script>`);
  app = await launch();
  home = (await app.state()).openOrder[0];
});

after(async () => {
  await app?.quit();
  await server?.stop();
});

beforeEach(async () => {
  await app.eval((ctx, home) => {
    const m = ctx.mgr();
    for (const id of [...m.openOrder]) if (id !== home) m.closeTab(id, true, false);
    m.switchToTab(home);
  }, home);
});

/**
 * Loads `url` in tab `id` as a user's navigation would add it to the history. History made by
 * script has no user gesture, and Chromium skips such entries on back.
 */
async function go(id: string, url: string) {
  await app.eval((ctx, id, url) => ctx.wc(id)!.loadURL(url), id, url);
  await app.waitForLoad(id);
}

const historyOf = (id: string) => app.eval((ctx, id) => {
  const h = ctx.wc(id)!.navigationHistory;
  return { urls: h.getAllEntries().map((e) => e.url), index: h.getActiveIndex() };
}, id);

const urlOf = (id: string) => app.eval((ctx, id) => ctx.wc(id)?.getURL(), id);

describe('history of a tab', () => {
  test('back and forward move through Chromium\'s history and the mirror follows', async () => {
    const t = await app.openTab(server.url('/p/one'));
    await go(t, server.url('/p/two'));
    await go(t, server.url('/p/three'));

    await app.command('nav.back');
    await app.poll(async () => (await urlOf(t)) === server.url('/p/two'), { what: 'back to two' });
    await app.command('nav.back');
    await app.poll(async () => (await urlOf(t)) === server.url('/p/one'), { what: 'back to one' });
    await app.command('nav.forward');
    await app.poll(async () => (await urlOf(t)) === server.url('/p/two'), { what: 'forward to two' });
    await app.waitForLoad(t);

    // tab.navHistory mirrors Chromium's history (syncNavHistory) and the session saves it.
    const s = await app.state();
    assert.deepEqual(s.tabs.find((x) => x.id === t)!.navHistory, {
      entries: [server.url('/p/one'), server.url('/p/two'), server.url('/p/three')],
      currentIndex: 1,
    });
  });

  test('replaceState rewrites the entry instead of adding one', async () => {
    const t = await app.openTab(server.url('/p/start'));
    await go(t, server.url('/replace'));
    await app.poll(async () => (await urlOf(t))?.endsWith('?n=2'), { what: 'the replaced URL' });
    const h = await historyOf(t);
    assert.deepEqual(h, { urls: [server.url('/p/start'), server.url('/replace?n=2')], index: 1 });
    await app.command('nav.back');
    await app.poll(async () => (await urlOf(t)) === server.url('/p/start'), { what: 'back past the replaced entry' });
  });

  test('back with nothing to go back to says so and stays', async () => {
    const t = await app.openTab(server.url('/p/only'));
    await app.command('nav.back');
    await app.waitForToast('No page to go back to');
    assert.equal(await urlOf(t), server.url('/p/only'));
    assert.equal((await app.state()).activeTabId, t);
  });

  test('forward with nothing to go forward to says so', async () => {
    await app.openTab(server.url('/p/only'));
    await app.command('nav.forward');
    await app.waitForToast('No page to go forward to');
  });
});

describe('back to the opener', () => {
  test('back in a tab opened by another, with no history of its own, closes it and returns to the opener', async () => {
    const opener = await app.openTab(server.url('/p/opener'));
    const child = await app.eval((ctx, url, opener) => ctx.mgr().openTab(url, true, opener) as string, server.url('/p/child'), opener);
    await app.waitForLoad(child);
    await app.command('nav.back');
    const s = await app.state();
    assert.equal(s.tabs.some((t) => t.id === child), false, 'the child closed');
    assert.equal(s.activeTabId, opener);
  });

  test('the opener is returned to even when it is not the most recent tab', async () => {
    const opener = await app.openTab(server.url('/p/opener'));
    const other = await app.openTab(server.url('/p/other'));
    const child = await app.eval((ctx, url, opener) => ctx.mgr().openTab(url, true, opener) as string, server.url('/p/child'), opener);
    await app.waitForLoad(child);
    // MRU: child, other, opener.
    await app.command('nav.back');
    const s = await app.state();
    assert.equal(s.activeTabId, opener);
    assert.ok(s.tabs.some((t) => t.id === other));
  });

  test('with history of its own, back goes back first and closes only after', async () => {
    const opener = await app.openTab(server.url('/p/opener'));
    const child = await app.eval((ctx, url, opener) => ctx.mgr().openTab(url, true, opener) as string, server.url('/p/c1'), opener);
    await app.waitForLoad(child);
    await go(child, server.url('/p/c2'));
    await app.command('nav.back');
    await app.poll(async () => (await urlOf(child)) === server.url('/p/c1'), { what: 'back within the child' });
    await app.waitForLoad(child);
    assert.equal((await app.state()).activeTabId, child);
    await app.command('nav.back');
    assert.equal((await app.state()).activeTabId, opener);
  });

  test('a pinned tab never closes on back', async () => {
    const opener = await app.openTab(server.url('/p/opener'));
    const child = await app.eval((ctx, url, opener) => ctx.mgr().openTab(url, true, opener) as string, server.url('/p/child'), opener);
    await app.waitForLoad(child);
    await app.eval((ctx, id) => ctx.mgr().setPinned(id, true), child);
    await app.command('nav.back');
    const s = await app.state();
    assert.equal(s.activeTabId, child);
    assert.equal(s.tabs.find((t) => t.id === child)!.openerId, undefined, 'pinning drops the opener');
    await app.eval((ctx, id) => ctx.mgr().setPinned(id, false), child);
  });

  test('once the opener is closed, back no longer closes the tab', async () => {
    const opener = await app.openTab(server.url('/p/opener'));
    const child = await app.eval((ctx, url, opener) => ctx.mgr().openTab(url, true, opener) as string, server.url('/p/child'), opener);
    await app.waitForLoad(child);
    await app.eval((ctx, id) => ctx.mgr().closeTab(id), opener);
    await app.command('nav.back');
    const s = await app.state();
    assert.equal(s.activeTabId, child);
  });
});

describe('back and forward across tabs', () => {
  test('walks the places visited in all tabs, switching tabs on the way', async () => {
    const a = await app.openTab(server.url('/p/a1'));
    await go(a, server.url('/p/a2'));
    const b = await app.openTab(server.url('/p/b1'));

    await app.command('nav.backAcrossTabs');
    assert.equal((await app.state()).activeTabId, a);
    assert.equal(await urlOf(a), server.url('/p/a2'));

    await app.command('nav.backAcrossTabs');
    await app.poll(async () => (await urlOf(a)) === server.url('/p/a1'), { what: 'a1' });
    await app.waitForLoad(a);
    assert.equal((await app.state()).activeTabId, a);

    await app.command('nav.forwardAcrossTabs');
    await app.poll(async () => (await urlOf(a)) === server.url('/p/a2'), { what: 'a2 again' });
    await app.waitForLoad(a);
    await app.command('nav.forwardAcrossTabs');
    assert.equal((await app.state()).activeTabId, b);
  });

  test('skips the places of a closed tab', async () => {
    const a = await app.openTab(server.url('/p/a'));
    const b = await app.openTab(server.url('/p/b'));
    const c = await app.openTab(server.url('/p/c'));
    await app.eval((ctx, id) => ctx.mgr().closeTab(id), b);
    await app.eval((ctx, id) => ctx.mgr().switchToTab(id), c);
    await app.command('nav.backAcrossTabs');
    assert.equal((await app.state()).activeTabId, a);
  });

  test('says so when there is nothing further back', async () => {
    await app.command('nav.backAcrossTabs');
    // Home, the first place, may be where the window started; go to the very start first.
    for (let i = 0; i < 5; i++) await app.command('nav.backAcrossTabs');
    await app.waitForToast('Nothing further back across tabs');
  });
});
