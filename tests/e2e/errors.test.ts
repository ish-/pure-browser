/**
 * Load errors, crashes, beforeunload and HTTP auth (docs/architecture/errors.md). Sheets are
 * answered by the dialog stub.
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
/** A port nothing listens on: connections are refused. */
let closedPort: number;

before(async () => {
  server = await new TestServer().start();
  server.route('/guarded', html('guarded', `<script>
    addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; });
  </script>`));
  server.route('/auth', (req, res) => {
    const expected = 'Basic ' + Buffer.from('user:secret').toString('base64');
    if (req.headers.authorization === expected) {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(html('signed in'));
    } else {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="test"', 'content-type': 'text/html' });
      res.end(html('unauthorized', '<p id="body">401 body</p>'));
    }
  });
  const probe = http.createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  closedPort = (probe.address() as AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));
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
    m.hideUi();
    for (const id of [...m.openOrder]) if (id !== home) m.closeTab(id, true, false);
    m.switchToTab(home);
  }, home);
  await app.stubDialogs();
});

describe('load errors', () => {
  test('a refused connection shows the error page under the failed URL, with no history visit', async () => {
    const url = `http://127.0.0.1:${closedPort}/nothing-here`;
    const t = await app.eval((ctx, url) => ctx.mgr().openTab(url) as string, url);
    await app.waitFor((ctx, t, url) => ctx.tab(t)?.url === url && !ctx.wc(t)!.isLoading(), { what: 'the failed load' }, t, url);
    const s = await app.state();
    assert.deepEqual(s.tabs.find((x) => x.id === t)!.navHistory, { entries: [url], currentIndex: 0 });
    // The page names the host in its title, and says why in a closed shadow root.
    await app.poll(async () => (await app.eval((ctx, t) => ctx.wc(t)!.getTitle(), t)) === `127.0.0.1:${closedPort}`, { what: 'the error page title' });
    const text = await app.poll(async () => { const t2 = await app.pageText(t); return /refused to connect/.test(t2) && t2; }, { what: 'the error text' });
    assert.match(text, new RegExp(`127\\.0\\.0\\.1:${closedPort} refused to connect\\.`));
    const visits = await app.inOverlay((u) => (window as any).browserAPI.historySearch(u), url);
    assert.deepEqual(visits.filter((v: any) => v.url === url), []);
  });
});

describe('crashes', () => {
  test('the active tab\'s crash asks; Reload brings the page back', async () => {
    await app.stubDialogs([{ response: 0 }]);
    const t = await app.openTab(server.url('/p/crashy'));
    await app.eval((ctx, t) => ctx.wc(t)!.forcefullyCrashRenderer(), t);
    const [sheet] = await app.poll(async () => { const d = await app.dialogs(); return d.length ? d : false; }, { what: 'the crash sheet' });
    assert.deepEqual(sheet.buttons, ['Reload', 'Close Tab', 'Cancel']);
    await app.poll(() => app.eval((ctx, t) => { const wc = ctx.wc(t)!; return !wc.isCrashed() && !wc.isLoading(); }, t), { what: 'the reload' });
    assert.equal(await app.inTab(t, () => document.title), 'crashy');
  });

  test('Close Tab in the crash sheet closes the tab', async () => {
    await app.stubDialogs([{ response: 1 }]);
    const t = await app.openTab(server.url('/p/crashy'));
    await app.eval((ctx, t) => ctx.wc(t)!.forcefullyCrashRenderer(), t);
    await app.waitFor((ctx, t) => !ctx.state().tabs.some((x: any) => x.id === t), { what: 'the tab to close' }, t);
  });

  test('a background tab that crashed reloads when switched to, without asking', async () => {
    const t = await app.openTab(server.url('/p/background'));
    await app.openTab(server.url('/p/front'));
    await app.eval((ctx, t) => ctx.wc(t)!.forcefullyCrashRenderer(), t);
    await app.waitFor((ctx, t) => ctx.wc(t)!.isCrashed(), { what: 'the crash' }, t);
    await app.eval((ctx, t) => ctx.mgr().switchToTab(t), t);
    await app.poll(() => app.eval((ctx, t) => { const wc = ctx.wc(t)!; return !wc.isCrashed() && !wc.isLoading(); }, t), { what: 'the reload' });
    assert.equal(await app.inTab(t, () => document.title), 'background');
    assert.equal((await app.dialogs()).length, 0);
  });
});

describe('beforeunload', () => {
  test('reloading a page that asks to stay shows "Reload site?"; Cancel keeps it', async () => {
    await app.stubDialogs([{ response: 1 }]);
    const t = await app.openTab(server.url('/guarded'));
    // beforeunload asks only after the page had a user gesture.
    await app.click(t, 'body');
    await app.inTab(t, () => { (window as any).marker = 'still here'; });
    await app.command('page.reload');
    const [sheet] = await app.poll(async () => { const d = await app.dialogs(); return d.length ? d : false; }, { what: 'the sheet' });
    assert.deepEqual(sheet.buttons, ['Reload', 'Cancel']);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await app.inTab(t, () => (window as any).marker), 'still here', 'not reloaded');
  });

  test('Leave goes on to the next page', async () => {
    await app.stubDialogs([{ response: 0 }]);
    const t = await app.openTab(server.url('/guarded'));
    await app.click(t, 'body');
    await app.eval((ctx, t, url) => ctx.wc(t)!.loadURL(url).catch(() => {}), t, server.url('/p/next'));
    await app.poll(async () => (await app.eval((ctx, t) => ctx.wc(t)!.getURL(), t)) === server.url('/p/next'), { what: 'the next page' });
    const [sheet] = await app.dialogs();
    assert.deepEqual(sheet.buttons, ['Leave', 'Cancel']);
  });
});

describe('HTTP auth', () => {
  test('the overlay asks; Sign In sends the credentials and the page loads', async () => {
    const t = await app.eval((ctx, url) => ctx.mgr().openTab(url) as string, server.url('/auth'));
    await app.waitFor((ctx) => ctx.uiMode() === 'auth', { what: 'the auth prompt' });
    await app.inOverlay(() => (window as any).browserAPI.authSubmit('user', 'secret'));
    await app.poll(async () => (await app.eval((ctx, t) => ctx.wc(t)!.getTitle(), t)) === 'signed in', { what: 'the signed-in page' });
    assert.equal(await app.eval((ctx) => ctx.uiMode()), 'hidden');
  });

  test('leaving the prompt cancels: the page shows the server\'s 401 body', async () => {
    // Credentials stay in Chromium's auth cache for the run: another realm path is not enough,
    // so this asks on the other origin.
    const url = server.otherOrigin('/auth');
    const t = await app.eval((ctx, url) => ctx.mgr().openTab(url) as string, url);
    await app.waitFor((ctx) => ctx.uiMode() === 'auth', { what: 'the auth prompt' });
    await app.inOverlay(() => (window as any).browserAPI.hideUi());
    await app.poll(async () => (await app.eval((ctx, t) => ctx.wc(t)!.getTitle(), t)) === 'unauthorized', { what: 'the 401 page' });
  });
});
