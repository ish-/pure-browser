/**
 * The session and the other files in userData across a restart (docs/architecture/persistence.md).
 * Each test starts an instance of its own and restarts it on the same profile.
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { launch, type App } from './lib/app.ts';
import { html, TestServer } from './lib/server.ts';

let server: TestServer;
/** Instances still running when a test fails: `after` takes them down. */
const running = new Set<App>();

async function start(opts?: Parameters<typeof launch>[0]): Promise<App> {
  const app = await launch(opts);
  running.add(app);
  return app;
}

async function restart(app: App, opts?: Parameters<App['restart']>[0]): Promise<App> {
  running.delete(app);
  const next = await app.restart(opts);
  running.add(next);
  return next;
}

async function quit(app: App) {
  running.delete(app);
  await app.quit();
}

before(async () => {
  server = await new TestServer().start();
  server.route('/tall', html('tall', '<div style="height:6000px">tall</div>'));
  server.route('/cookie', (_req, res) => {
    // No Expires: a session cookie, which Chromium itself would drop on quit.
    res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'sid=abc; Path=/' });
    res.end(html('cookie'));
  });
});

after(async () => {
  for (const app of running) await app.kill();
  await server?.stop();
});

/** Opens `url` as a user's navigation would add it to tab `id`'s history. */
async function go(app: App, id: string, url: string) {
  await app.eval((ctx, id, url) => ctx.wc(id)!.loadURL(url), id, url);
  await app.waitForLoad(id);
}

describe('session', () => {
  test('a restart brings back both orderings, the active tab, openers and pinned tabs', async () => {
    let app = await start();
    const home = (await app.state()).openOrder[0];
    const a = await app.openTab(server.url('/p/a'));
    const b = await app.eval((ctx, url, a) => ctx.mgr().openTab(url, true, a) as string, server.url('/p/b'), a);
    await app.waitForLoad(b);
    const c = await app.openTab(server.url('/p/c'));
    await app.eval((ctx, c) => ctx.mgr().setPinned(c, true), c);
    await app.eval((ctx, b) => ctx.mgr().switchToTab(b), b);
    const before = await app.state();
    assert.deepEqual(before.openOrder, [c, home, a, b]);

    app = await restart(app);
    const after = await app.state();
    assert.deepEqual(after.openOrder, before.openOrder);
    assert.deepEqual(after.switchHistory, before.switchHistory);
    assert.equal(after.activeTabId, b);
    assert.equal(after.tabs.find((t) => t.id === b)!.openerId, a);
    assert.equal(after.tabs.find((t) => t.id === c)!.pinned?.url, server.url('/p/c'));
    assert.equal(await app.waitForLoad(b), server.url('/p/b'));
    await quit(app);
  });

  test('a restored tab loads only when it is switched to', async () => {
    let app = await start();
    const a = await app.openTab(server.url('/p/a'));
    const b = await app.openTab(server.url('/p/b'));
    app = await restart(app);
    assert.equal(await app.eval((ctx, a) => !!ctx.tab(a).view, a), false, 'a has no page yet');
    assert.equal(await app.eval((ctx, b) => !!ctx.tab(b).view, b), true, 'the active tab loads');
    await app.eval((ctx, a) => ctx.mgr().switchToTab(a), a);
    assert.equal(await app.waitForLoad(a), server.url('/p/a'));
    await quit(app);
  });

  test('a restored tab keeps its back/forward history and scroll position', async () => {
    let app = await start();
    const t = await app.openTab(server.url('/p/first'));
    await go(app, t, server.url('/tall'));
    await app.commitPageState(t, () => app.inTab(t, () => window.scrollTo(0, 1500)));

    app = await restart(app);
    await app.waitForLoad(t);
    const history = await app.eval((ctx, t) => {
      const h = ctx.wc(t)!.navigationHistory;
      return { urls: h.getAllEntries().map((e) => e.url), index: h.getActiveIndex(), canGoBack: h.canGoBack() };
    }, t);
    assert.deepEqual(history, { urls: [server.url('/p/first'), server.url('/tall')], index: 1, canGoBack: true });
    assert.equal(await app.poll(() => app.inTab(t, () => window.scrollY), { what: 'the scroll position' }), 1500);
    await app.command('nav.back');
    await app.poll(async () => (await app.eval((ctx, t) => ctx.wc(t)!.getURL(), t)) === server.url('/p/first'), { what: 'back to the first page' });
    await quit(app);
  });

  test('a tab kept awake loads at once after a restart', async () => {
    let app = await start();
    const a = await app.openTab(server.url('/p/awake'));
    await app.eval((ctx, a) => ctx.mgr().setKeepAwake(a, true), a);
    await app.openTab(server.url('/p/front'));
    app = await restart(app);
    assert.equal(await app.waitForLoad(a), server.url('/p/awake'));
    assert.equal(await app.eval((ctx, a) => ctx.tab(a).view.getVisible(), a), true, 'its view stays visible behind the front tab');
    await quit(app);
  });

  test('a change is saved within about a second, atomically, without quitting', async () => {
    const app = await start();
    const a = await app.openTab(server.url('/p/saved'));
    // The window's space has the tab (src/main/spaces.ts).
    const shown = (s: any) => s?.spaces?.find((sp: { id: string }) => sp.id === s.windows?.[0]?.spaceId);
    const saved = await app.poll(() => {
      const s = app.readProfileJson('session.json');
      return shown(s)?.tabs?.some((t: { id: string }) => t.id === a) && s;
    }, { what: 'session.json with the new tab', timeout: 3000 });
    assert.ok(shown(saved).openOrder.includes(a));
    assert.equal(fs.existsSync(path.join(app.profile, 'session.json.tmp')), false, 'no temp file left behind');

    // A crash (no quit work) loses nothing that was saved.
    app.keepProfile = true;
    await app.kill();
    running.delete(app);
    const next = await start({ profile: app.profile });
    assert.ok((await next.state()).openOrder.includes(a));
    await quit(next);
    fs.rmSync(app.profile, { recursive: true, force: true });
  });
});

describe('settings and data', () => {
  test('a setting changed in the overlay is saved and survives a restart', async () => {
    let app = await start();
    await app.inOverlay(() => (window as any).browserAPI.settingsSet('pageZoom', 125));
    await app.poll(() => app.readProfileJson('settings.json')?.pageZoom === 125, { what: 'settings.json' });
    app = await restart(app);
    assert.equal(await app.eval((ctx) => ctx.settings().pageZoom), 125);
    assert.equal(await app.inOverlay(async () => (await (window as any).browserAPI.settingsGet()).pageZoom), 125);
    await quit(app);
  });

  test('session cookies are kept across a restart', async () => {
    let app = await start();
    await app.openTab(server.url('/cookie'));
    app = await restart(app);
    const saved = app.readProfileJson<Array<{ name: string }>>('session-cookies.json');
    assert.ok(saved?.some((c) => c.name === 'sid'), 'written to session-cookies.json on quit');
    const t = await app.openTab(server.url('/p/after'));
    assert.match(await app.inTab(t, () => document.cookie), /sid=abc/);
    await quit(app);
  });

  test('clearDataOnExit leaves no history, session cookies or archived tabs behind', async () => {
    const app = await start({ settings: { clearDataOnExit: true } });
    await app.openTab(server.url('/cookie'));
    await app.openTab(server.url('/p/visited'));
    const a = await app.openTab(server.url('/p/archived'));
    await app.openTab(server.url('/p/front'));
    assert.equal(await app.eval((ctx, a) => ctx.mgr().archiveTab(a), a), true);
    // There is something to clear: the visit is in the history, the tab in the archive.
    await app.poll(() => app.inOverlay(async (url) => (await (window as any).browserAPI.historySearch('visited')).some((e: any) => e.url === url), server.url('/p/visited')), { what: 'the visit in the history' });
    assert.equal((await app.inOverlay(() => (window as any).browserAPI.archivedTabs())).length, 1);
    app.keepProfile = true;
    await quit(app);
    try {
      assert.equal(fs.existsSync(path.join(app.profile, 'session-cookies.json')), false);
      const db = new DatabaseSync(path.join(app.profile, 'history.db'), { readOnly: true });
      const rows = db.prepare('SELECT url FROM visits').all();
      db.close();
      assert.deepEqual(rows, []);
      const archived = app.readProfileJson<unknown[]>('archived-tabs.json');
      assert.ok(!archived || archived.length === 0, JSON.stringify(archived));
    } finally {
      fs.rmSync(app.profile, { recursive: true, force: true });
    }
  });
});
