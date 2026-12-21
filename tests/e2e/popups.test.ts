/**
 * Links to a new tab, window.open and background tabs (docs/architecture/tabs.md#openers-and-popups).
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { launch, type App } from './lib/app.ts';
import { html, TestServer } from './lib/server.ts';

let app: App;
let server: TestServer;
let home: string;

before(async () => {
  server = await new TestServer().start();
  server.route('/opener', html('opener', `
    <a id="blank" target="_blank" href="/p/child">new tab</a>
    <a id="link" href="/p/target">link</a>
    <button id="open" onclick="window.open('/popup', 'pop', 'width=400,height=300')">popup</button>
    <script>
      window.addEventListener('message', (e) => { document.title = 'got:' + e.data; });
    </script>`));
  server.route('/popup', html('popup', `
    <button id="close" onclick="window.close()">close</button>
    <script>window.opener && window.opener.postMessage('hello', '*');</script>`));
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

/** Waits until window 0 has `n` tabs and returns its state. */
const tabsCount = (n: number) => app.waitFor((ctx, n) => ctx.state().tabs.length === n && ctx.state(), { what: `${n} tabs` }, n);

describe('links to a new tab', () => {
  test('target=_blank opens a foreground tab right after the current one, the current one its opener', async () => {
    const opener = await app.openTab(server.url('/opener'));
    const other = await app.openTab(server.url('/p/other'));
    await app.eval((ctx, id) => ctx.mgr().switchToTab(id), opener);
    await app.click(opener, '#blank');
    const s = await tabsCount(4);
    const child = s.activeTabId!;
    assert.notEqual(child, opener);
    assert.deepEqual(s.openOrder, [home, opener, child, other]);
    assert.equal(s.tabs.find((t) => t.id === child)!.openerId, opener);
    assert.equal(await app.waitForLoad(child), server.url('/p/child'));
  });

  test('⌘-click opens a background tab after the current one and says so', async () => {
    const opener = await app.openTab(server.url('/opener'));
    await app.click(opener, '#link', { modifiers: ['meta'] });
    const s = await tabsCount(3);
    assert.equal(s.activeTabId, opener, 'the current tab stays in front');
    const bg = s.openOrder[2];
    assert.equal(s.switchHistory[1], bg, 'Ctrl+Tab goes to it next');
    assert.equal(s.tabs.find((t) => t.id === bg)!.openerId, opener);
    await app.waitForToast('Opened in a background tab');
    assert.equal(await app.waitForLoad(bg), server.url('/p/target'));
  });

  test('a middle click opens a background tab too', async () => {
    const opener = await app.openTab(server.url('/opener'));
    await app.click(opener, '#link', { button: 'middle' });
    const s = await tabsCount(3);
    assert.equal(s.activeTabId, opener);
  });
});

describe('window.open', () => {
  test('the popup is a tab that keeps window.opener: postMessage reaches the opener', async () => {
    const opener = await app.openTab(server.url('/opener'));
    await app.click(opener, '#open');
    const s = await tabsCount(3);
    const popup = s.activeTabId!;
    assert.notEqual(popup, opener);
    assert.equal(s.tabs.find((t) => t.id === popup)!.openerId, opener);
    await app.waitForLoad(popup);
    assert.equal(await app.inTab(popup, () => window.opener !== null), true);
    await app.poll(async () => (await app.inTab(opener, () => document.title)) === 'got:hello', { what: 'the message in the opener' });
  });

  test('the popup\'s window.close() closes its tab and returns to the opener', async () => {
    const opener = await app.openTab(server.url('/opener'));
    await app.click(opener, '#open');
    const popup = (await tabsCount(3)).activeTabId!;
    await app.waitForLoad(popup);
    await app.click(popup, '#close');
    const s = await tabsCount(2);
    assert.equal(s.tabs.some((t) => t.id === popup), false);
    assert.equal(s.activeTabId, opener);
  });

  test('closing the opener leaves its popup open', async () => {
    const opener = await app.openTab(server.url('/opener'));
    await app.click(opener, '#open');
    const popup = (await tabsCount(3)).activeTabId!;
    await app.waitForLoad(popup);
    await app.eval((ctx, id) => ctx.mgr().closeTab(id), opener);
    const s = await tabsCount(2);
    assert.ok(s.tabs.some((t) => t.id === popup));
    assert.equal(await app.inTab(popup, () => document.title), 'popup');
  });
});
