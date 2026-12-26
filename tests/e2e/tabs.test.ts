/**
 * Tabs: both orderings, the active tab, pinned tabs, ⌘1 – ⌘9, closing and reopening
 * (docs/architecture/tabs.md).
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { launch, type App } from './lib/app.ts';
import { TestServer } from './lib/server.ts';

let app: App;
let server: TestServer;
/** The tab the window started with (browser://home); every test starts from it alone. */
let home: string;

before(async () => {
  server = await new TestServer().start();
  app = await launch();
  home = (await app.state()).openOrder[0];
});

after(async () => {
  await app?.quit();
  await server?.stop();
});

beforeEach(async () => {
  // Close every tab but home, unremembered, and forget what ⌘⇧T would reopen. With home gone
  // (a test closed it), closing the last tab opens browser://home again.
  home = await app.eval((ctx, home) => {
    const m = ctx.mgr();
    const closeOthers = () => {
      for (const id of [...m.openOrder]) if (id !== home || m.tabs.get(id).pinned) m.closeTab(id, true, false);
    };
    closeOthers();
    while (m.reopenClosedTab()) closeOthers();
    const first = m.openOrder[0];
    m.switchToTab(first);
    return first as string;
  }, home);
});

/** Both orderings hold exactly the window's tabs. */
function assertOrderingsConsistent(s: Awaited<ReturnType<App['state']>>) {
  const ids = s.tabs.map((t) => t.id).sort();
  assert.deepEqual([...s.openOrder].sort(), ids, 'openOrder holds every tab once');
  assert.deepEqual([...s.switchHistory].sort(), ids, 'switchHistory holds every tab once');
  if (s.activeTabId) assert.equal(s.switchHistory[0], s.activeTabId, 'the active tab is first in switchHistory');
}

describe('orderings', () => {
  test('a new window has one tab, browser://home, in both orderings', async () => {
    const s = await app.state();
    assert.equal(s.tabs.length, 1);
    assert.equal(s.tabs[0].url, 'browser://home');
    assert.deepEqual(s.openOrder, [home]);
    assert.deepEqual(s.switchHistory, [home]);
    assert.equal(s.activeTabId, home);
  });

  test('opening a tab appends it to openOrder and puts it first in switchHistory', async () => {
    const a = await app.openTab(server.url('/p/a'));
    const b = await app.openTab(server.url('/p/b'));
    const s = await app.state();
    assert.deepEqual(s.openOrder, [home, a, b]);
    assert.deepEqual(s.switchHistory, [b, a, home]);
    assert.equal(s.activeTabId, b);
  });

  test('switching reorders switchHistory only', async () => {
    const a = await app.openTab(server.url('/p/a'));
    const b = await app.openTab(server.url('/p/b'));
    await app.eval((ctx, id) => ctx.mgr().switchToTab(id), a);
    const s = await app.state();
    assert.deepEqual(s.openOrder, [home, a, b]);
    assert.deepEqual(s.switchHistory, [a, b, home]);
    assert.equal(s.activeTabId, a);
  });

  test('closing the active tab falls back to the most recent tab, not its neighbour', async () => {
    const a = await app.openTab(server.url('/p/a'));
    const b = await app.openTab(server.url('/p/b'));
    await app.eval((ctx, id) => ctx.mgr().switchToTab(id), home);
    await app.eval((ctx, id) => ctx.mgr().switchToTab(id), b);
    // MRU: b, home, a.
    await app.command('tab.close');
    const s = await app.state();
    assert.deepEqual(s.openOrder, [home, a]);
    assert.deepEqual(s.switchHistory, [home, a]);
    assert.equal(s.activeTabId, home);
  });

  test('closing a background tab keeps the active tab', async () => {
    const a = await app.openTab(server.url('/p/a'));
    const b = await app.openTab(server.url('/p/b'));
    await app.eval((ctx, id) => ctx.mgr().closeTab(id), a);
    const s = await app.state();
    assert.equal(s.activeTabId, b);
    assert.deepEqual(s.openOrder, [home, b]);
    assertOrderingsConsistent(s);
  });

  test('a background tab goes right after the current one, second in switchHistory', async () => {
    const a = await app.openTab(server.url('/p/a'));
    const b = await app.openTab(server.url('/p/b'));
    await app.eval((ctx, id) => ctx.mgr().switchToTab(id), a);
    const bg = await app.eval((ctx, url) => ctx.mgr().openTabInBackground(url) as string, server.url('/p/bg'));
    const s = await app.state();
    assert.deepEqual(s.openOrder, [home, a, bg, b]);
    assert.deepEqual(s.switchHistory, [a, bg, b, home]);
    assert.equal(s.activeTabId, a);
  });

  test('the last tab closed leaves browser://home, the window stays (closeWindowWithLastTab off)', async () => {
    await app.eval((ctx) => ctx.mgr().closeTab(ctx.activeId()));
    const s = await app.waitFor((ctx) => ctx.state().tabs.length === 1 && ctx.state());
    assert.equal(s.tabs[0].url, 'browser://home');
    assertOrderingsConsistent(s);
    assert.equal(await app.eval((ctx) => ctx.windows().length), 1);
  });
});

describe('a new tab that has not painted yet', () => {
  /** The window's views from the bottom: a tab's id, 'shield' for a plain View, null for the rest (notices, hints). */
  const views = () => app.eval((ctx) => {
    const m = ctx.mgr();
    return ctx.win().contentView.children.map((v: any) => {
      for (const [id, tab] of m.tabs) if (tab.view === v) return id as string;
      return v.webContents ? null : 'shield';
    });
  });
  const waiting = () => app.eval((ctx) => !!ctx.mgr().pendingShow);

  // Real clicks do not go through the window here (CDP and sendInputEvent go straight to a page):
  // that the shield stops them was tested by hand with native events.
  test('waits under the tab in front, which a shield covers until then', async () => {
    let answer = () => {};
    server.route('/late', (_req, res) => {
      answer = () => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<!doctype html><title>late</title><h1>late</h1>');
      };
    });
    const a = await app.openTab(server.url('/p/a'));
    await app.poll(async () => !(await waiting()), { what: 'tab a in front' });
    assert.ok(!(await views()).includes('shield'));

    const late = await app.eval((ctx, url) => ctx.mgr().openTab(url) as string, server.url('/late'));
    let order = await views();
    assert.deepEqual(order.slice(order.indexOf(late), order.indexOf(late) + 3), [late, a, 'shield']);
    assert.ok(await app.eval((ctx, a) => {
      const shield = ctx.win().contentView.children.find((v: any) => !v.webContents)!;
      return JSON.stringify(shield.getBounds()) === JSON.stringify(ctx.tab(a).view.getBounds());
    }, a), 'the shield covers the whole page');

    // A background tab raises the tab in front again: the shield stays on it.
    await app.eval((ctx, url) => { ctx.mgr().openTabInBackground(url); }, server.url('/p/bg'));
    order = await views();
    assert.equal(order.indexOf('shield'), order.indexOf(a) + 1);
    assert.equal(order.filter((v) => v === 'shield').length, 1);

    assert.ok(await waiting(), 'the tab still waits');
    answer();
    await app.poll(async () => !(await waiting()), { what: 'the late tab in front' });
    order = await views();
    assert.ok(!order.includes('shield'));
    assert.ok(order.indexOf(late) > order.indexOf(a));
  });
});

describe('⌘1 – ⌘9', () => {
  test('⌘N goes to the Nth tab in open order, ⌘9 to the last', async () => {
    const ids = [home];
    for (const n of ['a', 'b', 'c']) ids.push(await app.openTab(server.url(`/p/${n}`)));
    await app.command('tab.select2');
    assert.equal((await app.state()).activeTabId, ids[1]);
    await app.command('tab.select1');
    assert.equal((await app.state()).activeTabId, ids[0]);
    await app.command('tab.select9');
    assert.equal((await app.state()).activeTabId, ids[3]);
    // No 7th tab: nothing changes.
    await app.command('tab.select7');
    assert.equal((await app.state()).activeTabId, ids[3]);
  });
});

describe('pinned tabs', () => {
  test('a pinned tab moves first in openOrder and keeps the page it was pinned at', async () => {
    const a = await app.openTab(server.url('/p/a'));
    const b = await app.openTab(server.url('/p/b'));
    await app.command('tab.togglePin');
    const s = await app.state();
    assert.deepEqual(s.openOrder, [b, home, a]);
    const pinned = s.tabs.find((t) => t.id === b)!.pinned!;
    assert.equal(pinned.url, server.url('/p/b'));
    assert.equal(pinned.title, 'b');
    // A tab opened from it goes first after the Pinned section.
    const c = await app.eval((ctx, url) => ctx.mgr().openTab(url, true) as string, server.url('/p/c'));
    assert.deepEqual((await app.state()).openOrder, [b, c, home, a]);
  });

  test('closing a pinned tab unloads it back to its pinned page instead of removing it', async () => {
    const p = await app.openTab(server.url('/p/pinned'));
    await app.eval((ctx, id) => ctx.mgr().setPinned(id, true), p);
    // Navigate away from the pinned page, then ⌘W.
    await app.eval((ctx, id, url) => ctx.wc(id)!.loadURL(url), p, server.url('/p/elsewhere'));
    await app.waitForLoad(p);
    await app.command('tab.close');
    const s = await app.state();
    const tab = s.tabs.find((t) => t.id === p)!;
    assert.ok(tab, 'the pinned tab is still there');
    assert.equal(tab.url, server.url('/p/pinned'));
    assert.deepEqual(tab.navHistory, { entries: [server.url('/p/pinned')], currentIndex: 0 });
    assert.equal(await app.eval((ctx, id) => !!ctx.tab(id).view, p), false, 'its page is unloaded');
    assert.equal(s.switchHistory.at(-1), p, 'it goes last in MRU order');
    assert.equal(s.activeTabId, home);
  });

  test('⌘⇧T puts a closed pinned tab\'s history back into it', async () => {
    const p = await app.openTab(server.url('/p/pinned'));
    await app.eval((ctx, id) => ctx.mgr().setPinned(id, true), p);
    await app.eval((ctx, id, url) => ctx.wc(id)!.loadURL(url), p, server.url('/p/elsewhere'));
    await app.waitForLoad(p);
    await app.command('tab.close');
    await app.command('tab.reopenClosed');
    await app.waitForLoad(p);
    const s = await app.state();
    assert.equal(s.tabs.length, 2, 'no new tab');
    assert.equal(s.activeTabId, p);
    assert.equal(s.tabs.find((t) => t.id === p)!.url, server.url('/p/elsewhere'));
    assert.equal(await app.eval((ctx, id) => ctx.wc(id)!.navigationHistory.canGoBack(), p), true);
  });

  test('unpinning puts the tab first after the pinned section', async () => {
    const a = await app.openTab(server.url('/p/a'));
    const b = await app.openTab(server.url('/p/b'));
    await app.eval((ctx, a, b) => { ctx.mgr().setPinned(a, true); ctx.mgr().setPinned(b, true); }, a, b);
    assert.deepEqual((await app.state()).openOrder, [a, b, home]);
    await app.eval((ctx, a) => ctx.mgr().setPinned(a, false), a);
    const s = await app.state();
    assert.deepEqual(s.openOrder, [b, a, home]);
    assert.equal(s.tabs.find((t) => t.id === a)!.pinned, undefined);
  });
});

describe('closing and reopening', () => {
  test('⌘⇧T reopens the last closed tab in its place, with its history', async () => {
    const a = await app.openTab(server.url('/p/a1'));
    await app.eval((ctx, id, url) => ctx.wc(id)!.loadURL(url), a, server.url('/p/a2'));
    await app.waitForLoad(a);
    const b = await app.openTab(server.url('/p/b'));
    await app.eval((ctx, id) => ctx.mgr().closeTab(id), a);
    await app.eval((ctx, id) => ctx.mgr().switchToTab(id), b);
    await app.command('tab.reopenClosed');
    const s = await app.state();
    const reopened = s.activeTabId!;
    assert.notEqual(reopened, a, 'a new tab id');
    assert.deepEqual(s.openOrder, [home, reopened, b], 'back in its place');
    await app.waitForLoad(reopened);
    const history = await app.eval((ctx, id) => {
      const h = ctx.wc(id)!.navigationHistory;
      return { urls: h.getAllEntries().map((e) => e.url), index: h.getActiveIndex() };
    }, reopened);
    assert.deepEqual(history, { urls: [server.url('/p/a1'), server.url('/p/a2')], index: 1 });
    assertOrderingsConsistent(s);
  });

  test('⌘⇧T puts a tab whose place the pinned tabs took since right after them', async () => {
    const a = await app.openTab(server.url('/p/a'));
    const b = await app.openTab(server.url('/p/b'));
    const c = await app.openTab(server.url('/p/c'));
    await app.eval((ctx, a) => ctx.mgr().closeTab(a), a);
    // a was second; now the first two places are pinned.
    await app.eval((ctx, b, c) => { ctx.mgr().setPinned(b, true); ctx.mgr().setPinned(c, true); }, b, c);
    assert.deepEqual((await app.state()).openOrder, [b, c, home]);
    await app.command('tab.reopenClosed');
    const s = await app.state();
    assert.deepEqual(s.openOrder, [b, c, s.activeTabId, home], 'after the pinned tabs, not between them');
    assertOrderingsConsistent(s);
  });

  test('⌘⇧T restores the scroll position', async () => {
    server.route('/tall', '<!doctype html><title>tall</title><div style="height:5000px">tall</div>');
    const t = await app.openTab(server.url('/tall'));
    await app.commitPageState(t, () => app.inTab(t, () => window.scrollTo(0, 2345)));
    await app.command('tab.close');
    await app.command('tab.reopenClosed');
    const id = (await app.state()).activeTabId!;
    await app.waitForLoad(id);
    const y = await app.poll(() => app.inTab(id, () => window.scrollY || 0), { what: 'the scroll position' });
    assert.equal(y, 2345);
  });

  test('⌘⇧T with nothing closed does nothing', async () => {
    const shape = async () => {
      const s = await app.state();
      return { ids: s.tabs.map((t) => t.id), openOrder: s.openOrder, switchHistory: s.switchHistory, active: s.activeTabId };
    };
    const before = await shape();
    await app.command('tab.reopenClosed');
    assert.deepEqual(await shape(), before);
  });

  test('closing a tab hands the tabs it opened to its own opener', async () => {
    const a = await app.openTab(server.url('/p/a'));
    const b = await app.eval((ctx, url, a) => ctx.mgr().openTab(url, true, a) as string, server.url('/p/b'), a);
    const c = await app.eval((ctx, url, b) => ctx.mgr().openTab(url, true, b) as string, server.url('/p/c'), b);
    await app.eval((ctx, id) => ctx.mgr().closeTab(id), b);
    const s = await app.state();
    assert.equal(s.tabs.find((t) => t.id === c)!.openerId, a);
  });
});
