/**
 * The title bar strip (docs/architecture/title-bar.md). Unpinned, it slides over the page when the
 * pointer comes to the top of the focused window and goes 3 s after the pointer leaves, ⌥ held
 * keeping it away; it tells the tab's title and address, whether the tab loads, and whether it can
 * go back. The pointer and the focus are faked (app.fakePointer, app.fakeFocus): no real mouse.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { launch, type App } from './lib/app.ts';
import { html, TestServer } from './lib/server.ts';

let app: App;
let server: TestServer;
let tab: string;
/** The window's content width, for the thirds of the top edge. */
let width: number;

const POLLS = 300; // ms: six of the strip's 50 ms polls, to see that something does not happen
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  server = await new TestServer().start();
  server.route('/slow', (_req, res) => setTimeout(() => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html('slow')); }, 1500));
  // Unpinned: the auto-hiding strip.
  app = await launch({ settings: { showWindowControls: false } });
  width = await app.eval((ctx) => ctx.win().getContentBounds().width);
});

after(async () => {
  await app?.fakePointer(null);
  await app?.quit();
  await server?.stop();
});

/** The auto-hiding strip's view: shown, on top of the other views; null while there is none. */
const strip = () => app.eval((ctx) => {
  const children = ctx.win().contentView.children as any[];
  const view = children.find((v) => v.webContents?.getURL().endsWith('#autohide'));
  return view ? { shown: view.getVisible() as boolean, onTop: children[children.length - 1] === view } : null;
});
const stripShown = () => app.poll(async () => (await strip())?.shown === true, { what: 'the strip to show' });
const stripHidden = (timeout = 2000) => app.poll(async () => (await strip())?.shown === false, { what: 'the strip to hide', timeout });
/** The strip stays hidden through several polls. */
async function staysHidden(why: string) {
  await sleep(POLLS);
  assert.equal((await strip())?.shown, false, why);
}

describe('the auto-hiding strip', () => {
  beforeEach(async () => {
    await app.fakePointer({ x: width / 2, y: 400 });
    await app.fakeFocus(false);
    tab = (await app.state()).activeTabId!;
    await app.holdAlt(tab, false);
    // Pinned and unpinned again: a new strip, hidden.
    await app.hotkey('view.windowControls');
    await app.waitFor((ctx) => !ctx.win().contentView.children.some((v: any) => v.webContents?.getURL().endsWith('#autohide')), { what: 'the pinned strip' });
    await app.hotkey('view.windowControls');
    await app.waitFor((ctx) => ctx.win().contentView.children.some((v: any) => v.webContents?.getURL().endsWith('#autohide') && !v.webContents.isLoading()), { what: 'a new auto-hiding strip' });
    assert.equal((await strip())?.shown, false);
    await app.fakeFocus(true);
  });

  test('comes when the pointer is at the top of the focused window, on top of the other views', async () => {
    await staysHidden('the pointer is in the page');
    await app.fakePointer({ x: width / 2, y: 10 });
    await stripShown();
    assert.equal((await strip())?.onTop, true);
  });

  test('does not come in a window that is not focused', async () => {
    await app.fakeFocus(false);
    await app.fakePointer({ x: width / 2, y: 10 });
    await staysHidden('not focused');
  });

  test('the outer thirds of the top take half the distance (titleBarRevealPx 32)', async () => {
    await app.fakePointer({ x: width * 0.1, y: 20 });
    await staysHidden('20 px down in the left third: more than 16');
    await app.fakePointer({ x: width * 0.9, y: 20 });
    await staysHidden('20 px down in the right third');
    await app.fakePointer({ x: width * 0.1, y: 10 });
    await stripShown();
  });

  test('stays while the pointer is on it, and goes 3 s after the pointer leaves', async () => {
    await app.fakePointer({ x: width / 2, y: 5 });
    await stripShown();
    // On the strip (28 px) and just below it (16 px more) it stays.
    await app.fakePointer({ x: width / 2, y: 40 });
    await sleep(3300);
    assert.equal((await strip())?.shown, true, 'still shown after 3.3 s on it');
    await app.fakePointer({ x: width / 2, y: 400 });
    const left = Date.now();
    await sleep(2500);
    assert.equal((await strip())?.shown, true, 'still shown 2.5 s after the pointer left');
    await stripHidden(3000);
    const after = Date.now() - left;
    assert.ok(after >= 3000 && after < 4500, `hidden ${after} ms after the pointer left`);
  });

  test('⌥ held at the top keeps it away, also once let go, until the pointer leaves the top and comes back', async () => {
    await app.holdAlt(tab, true);
    await app.fakePointer({ x: width / 2, y: 10 });
    await staysHidden('⌥ held');
    await app.holdAlt(tab, false);
    await staysHidden('⌥ let go, the pointer still at the top');
    await app.fakePointer({ x: width / 2, y: 400 });
    await sleep(POLLS);
    await app.fakePointer({ x: width / 2, y: 10 });
    await stripShown();
  });

  test('titleBarRevealPx sets the distance', async () => {
    await app.eval((ctx) => { ctx.electron.ipcMain.emit('settings:set', {}, 'titleBarRevealPx', 80); });
    try {
      await app.fakePointer({ x: width / 2, y: 60 });
      await stripShown();
    } finally {
      await app.eval((ctx) => { ctx.electron.ipcMain.emit('settings:set', {}, 'titleBarRevealPx', 32); });
    }
  });
});

describe('what the strip tells', () => {
  /** The pinned strip's page (the window's own webContents). */
  const inStrip = <T>(js: string) => app.eval((ctx, js) => ctx.win().webContents.executeJavaScript(js), js) as Promise<T>;
  const shown = () => inStrip<{ title: string; url: string; back: boolean; loading: boolean }>(`({
    title: document.getElementById('title-text').textContent,
    url: document.getElementById('url').textContent,
    back: !document.getElementById('back').disabled,
    loading: document.getElementById('page-icon').classList.contains('loading'),
  })`);

  before(async () => {
    await app.fakePointer(null);
    await app.fakeFocus(false);
    await app.hotkey('view.windowControls'); // pinned
    await app.waitFor((ctx) => !ctx.win().contentView.children.some((v: any) => v.webContents?.getURL().endsWith('#autohide')), { what: 'the pinned strip' });
  });

  test('the title and address of the tab in front, and Back once it has somewhere to go', async () => {
    const t = await app.openTab(server.url('/p/first'));
    await app.poll(async () => { const s = await shown(); return s.title === 'first' && s.url.includes(`127.0.0.1:${server.port}/p/first`) && !s.back && s; }, { what: 'the first page, no Back' });
    await app.eval((ctx, t, url) => ctx.wc(t)!.loadURL(url), t, server.url('/p/second'));
    await app.poll(async () => { const s = await shown(); return s.title === 'second' && s.back && s; }, { what: 'the second page, Back' });
  });

  test('a spinner while the tab loads', async () => {
    const t = await app.openTab(server.url('/p/start'));
    await app.eval((ctx, t, url) => { void ctx.wc(t)!.loadURL(url); }, t, server.url('/slow'));
    await app.poll(async () => (await shown()).loading, { what: 'the spinner' });
    await app.waitForLoad(t);
    await app.poll(async () => !(await shown()).loading && (await shown()).title === 'slow', { what: 'no spinner once loaded' });
  });

  test('the cross right of the URL closes the tab in front; a pinned one stays, unloaded', async () => {
    const closeShown = () => inStrip<boolean>(`!document.getElementById('close-tab').hidden`);
    const clickClose = () => inStrip(`document.getElementById('close-tab').click()`);
    const back = await app.openTab(server.url('/p/back'));
    const t = await app.openTab(server.url('/p/closing'));
    await app.poll(async () => (await shown()).title === 'closing' && await closeShown(), { what: 'the cross by the URL' });
    await clickClose();
    await app.poll(async () => { const s = await app.state(); return !s.tabs.some((x) => x.id === t) && s.activeTabId === back; }, { what: 'the tab closed, the one before it in front' });

    const p = await app.openTab(server.url('/p/pinned'));
    await app.eval((ctx, id) => ctx.mgr().setPinned(id, true), p);
    await app.poll(async () => (await shown()).title === 'pinned', { what: 'the pinned tab in the strip' });
    await clickClose();
    await app.poll(async () => (await app.state()).activeTabId !== p, { what: 'another tab in front' });
    assert.ok((await app.state()).tabs.some((x) => x.id === p), 'the pinned tab is still there');
    assert.equal(await app.eval((ctx, id) => !!ctx.tab(id).view, p), false, 'its page is unloaded');
  });
});
