/**
 * Browsing history (HistoryManager, history.db): what is recorded and the overlay's calls
 * (docs/architecture/persistence.md).
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { launch, type App } from './lib/app.ts';
import { html, TestServer } from './lib/server.ts';

let app: App;
let server: TestServer;

type Visit = { id: string; url: string; title: string; visitCount: number };
const search = (q: string): Promise<Visit[]> => app.inOverlay((q) => (window as any).browserAPI.historySearch(q), q);
const all = (): Promise<Visit[]> => app.inOverlay(() => (window as any).browserAPI.historyGetAll());

before(async () => {
  server = await new TestServer().start();
  server.route('/titled', html('A Distinct Title'));
  server.route('/hash', html('hash', '<a id="jump" href="#section">jump</a><div id="section"></div>'));
  app = await launch();
});

after(async () => {
  await app?.quit();
  await server?.stop();
});

describe('history', () => {
  test('a visit is recorded with the page\'s title, found by title and by address', async () => {
    await app.openTab(server.url('/titled'));
    const byTitle = await app.poll(async () => (await search('Distinct')).find((v) => v.title === 'A Distinct Title'), { what: 'the visit' });
    assert.equal(byTitle.url, server.url('/titled'));
    assert.ok((await search('/titled')).some((v) => v.id === byTitle.id));
  });

  test('visiting again counts the visit in the same row', async () => {
    const t = await app.openTab(server.url('/p/again'));
    const first = await app.poll(async () => (await search('/p/again'))[0], { what: 'the first visit' });
    await app.eval((ctx, t) => ctx.wc(t)!.reload(), t);
    await app.waitForLoad(t);
    const rows = await app.poll(async () => {
      const r = await search('/p/again');
      return r.length === 1 && r[0].visitCount > first.visitCount && r;
    }, { what: 'the count to go up' });
    assert.equal(rows[0].url, server.url('/p/again'));
  });

  test('an in-page navigation is a visit of its own', async () => {
    const t = await app.openTab(server.url('/hash'));
    await app.click(t, '#jump');
    await app.poll(async () => (await search('#section')).some((v) => v.url === server.url('/hash#section')), { what: 'the #section visit' });
  });

  test('browser:// pages are not recorded', async () => {
    await app.command('view.settings');
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual((await all()).filter((v) => v.url.startsWith('browser:') || v.url.startsWith('file:')), []);
  });

  test('delete removes one entry; clear removes all', async () => {
    const [visit] = await search('Distinct');
    await app.inOverlay((id) => (window as any).browserAPI.historyDelete([id]), visit.id);
    assert.equal((await search('Distinct')).length, 0);
    assert.ok((await all()).length > 0);
    await app.inOverlay(() => (window as any).browserAPI.historyClear());
    assert.deepEqual(await all(), []);
  });

  // Last: it closes the database for the rest of the run.
  test('pages that go on loading once the quit has closed the database throw nothing', async () => {
    // As before-quit does once the quit work is done, while the windows are still open.
    await app.eval((ctx) => ctx.historyManager.flush());
    const t = await app.openTab(server.url('/titled'));
    await app.eval((ctx, t) => ctx.wc(t)!.reload(), t);
    await app.waitForLoad(t);
    await app.click(t, 'body');
    assert.deepEqual(await search('Distinct'), []);
    app.assertNoUncaught();
  });
});
