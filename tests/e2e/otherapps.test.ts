/**
 * Links and HTML files other apps hand Sygn (`open-url`, `open-file`), and the Default browser
 * row's status (docs/architecture/default-browser.md). macOS sends both events only to an app
 * that claims the scheme or the file type, which the bare Electron.app of the tests does not:
 * they are emitted here as Electron emits them. A link that launches Sygn (before `ready`) and
 * Launch Services itself were tried by hand with dist/Sygn.app (see the doc).
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, test } from 'node:test';
import { launch, type App } from './lib/app.ts';
import { TestServer } from './lib/server.ts';

let app: App;
let server: TestServer;

before(async () => {
  server = await new TestServer().start();
  app = await launch();
});

after(async () => {
  await app?.quit();
  await server?.stop();
});

/** What another app hands over, as Electron emits it. */
const handOver = (event: 'open-url' | 'open-file', what: string) =>
  app.eval((ctx, event, what) => { ctx.electron.app.emit(event, { preventDefault() {} }, what); }, event, what);

const urlsOf = async (i = 0) => (await app.state(i)).tabs.map((t) => t.url);

describe('links and files from other apps', () => {
  test('Electron.app, which claims no web links, cannot become the default browser', async () => {
    const status = await app.eval((ctx) => ctx.overlay().executeJavaScript('window.browserAPI.defaultBrowserStatus()'));
    assert.equal(status.isDefault, false);
    assert.match(status.unavailable ?? '', process.platform === 'darwin' ? /Electron\.app/ : /macOS/);
  });

  test('a link opens in the window last in front, in front, and the overlay closes', async () => {
    await app.command('window.new');
    await app.waitFor((ctx) => ctx.windows().length === 2 && !ctx.overlay(1).isLoading() && ctx.activeId(1) !== null, { what: 'the new window' });
    await app.eval((ctx) => ctx.mgr(1).showOmnibar());
    await app.waitFor((ctx) => ctx.uiMode(1) === 'omnibar', { what: 'the omnibar' });
    const before0 = await urlsOf(0);

    const url = server.url('/p/from-another-app');
    await handOver('open-url', url);
    const s = await app.waitFor((ctx, url) => {
      const s = ctx.state(1);
      return s.tabs.find((t) => t.id === s.activeTabId)?.url === url && s;
    }, { what: 'the link in front in window 2' }, url);
    assert.deepEqual(s.tabs.map((t) => t.url), ['browser://home', url]);
    assert.equal(await app.eval((ctx) => ctx.uiMode(1)), 'hidden');
    assert.deepEqual(await urlsOf(0), before0, 'window 1 is untouched');

    // Sygn.app claims only http and https.
    await handOver('open-url', 'javascript:alert(1)');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await urlsOf(1)).length, 2);
    await app.eval((ctx) => ctx.win(1).close());
    await app.waitFor((ctx) => ctx.windows().length === 1);
  });

  test('an HTML file opens as a dropped one', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sygn-e2e-file-'));
    const file = path.join(dir, 'page.html');
    fs.writeFileSync(file, '<title>local page</title><p>from Finder</p>');
    try {
      await handOver('open-file', file);
      const url = pathToFileURL(file).href;
      await app.waitFor((ctx, url) => {
        const s = ctx.state();
        return s.tabs.find((t) => t.id === s.activeTabId)?.url === url;
      }, { what: 'the file in front' }, url);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('with no window open, a link opens a window of its own', { skip: process.platform !== 'darwin' && 'the app quits with its last window' }, async () => {
    await app.eval((ctx) => { for (const w of ctx.windows()) w.close(); });
    await app.waitFor((ctx) => ctx.windows().length === 0, { what: 'no window' });
    const url = server.url('/p/into-no-window');
    await handOver('open-url', url);
    await app.waitFor((ctx) => ctx.windows().length === 1 && !ctx.overlay().isLoading(), { what: 'a new window' });
    // Nothing else opens a second one (no 'activate').
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await app.eval((ctx) => ctx.windows().length), 1);
    assert.deepEqual(await urlsOf(0), [url]);
  });
});
