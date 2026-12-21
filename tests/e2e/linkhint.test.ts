/**
 * The ⌥ link hint (docs/architecture/notices-and-link-hint.md): while ⌥ is held, what is under the
 * pointer shows at the bottom of the page, and ⌥-click does what the hint says instead of reaching
 * the page. The pointer and the focus are faked (app.fakePointer, app.fakeFocus); a mouse move sent
 * to the page makes Chromium tell the link under it, as a real one does.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { launch, type App } from './lib/app.ts';
import { html, TestServer } from './lib/server.ts';

// A 2 × 1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR42mP8z8DwnwEJAAAz9gH/JTJ6iQAAAABJRU5ErkJggg==', 'base64');

let app: App;
let server: TestServer;
let home: string;
let page: string;

before(async () => {
  server = await new TestServer().start();
  server.route('/pixel.png', (_req, res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG); });
  server.route('/links', html('links', `
    <style>body { margin: 0; font: 16px sans-serif } a, img, h2 { display: block; margin: 30px; width: 200px; height: 40px }</style>
    <a id="open" href="/p/target">Open target</a>
    <a id="same" href="#sec">Same page</a>
    <img id="img" src="/pixel.png" alt="Pixel">
    <h2 id="sec">Section</h2>
    <p id="plain">Plain text</p>
    <script>
      window.clicks = 0; window.downs = 0;
      document.addEventListener('click', () => window.clicks++);
      document.addEventListener('mousedown', () => window.downs++);
    </script>`));
  app = await launch();
  home = (await app.state()).openOrder[0];
});

after(async () => {
  await app?.fakePointer(null);
  await app?.quit();
  await server?.stop();
});

beforeEach(async () => {
  await app.fakeFocus(false);
  await app.eval((ctx, home) => {
    const m = ctx.mgr();
    m.hideUi();
    for (const id of [...m.openOrder]) if (id !== home) m.closeTab(id, true, false);
    m.switchToTab(home);
  }, home);
  page = await app.openTab(server.url('/links'));
  await app.inTab(page, () => new Promise((r) => { const img = document.getElementById('img') as HTMLImageElement; img.complete ? r(0) : img.onload = () => r(0); }));
  await app.fakeFocus(true);
});

/** Points at the middle of `selector` in the tab in front: the pointer, and a mouse move to the page. */
async function pointAt(selector: string) {
  const rect = await app.inTab(page, (s) => { const r = document.querySelector(s)!.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, selector);
  const area = await app.eval((ctx) => ctx.mgr().tabBounds());
  const zoom = await app.eval((ctx, page) => ctx.wc(page)!.getZoomFactor(), page);
  await app.fakePointer({ x: area.x + rect.x * zoom, y: area.y + rect.y * zoom });
  await app.eval((ctx, page, p) => ctx.wc(page)!.sendInputEvent({ type: 'mouseMove', x: Math.round(p.x), y: Math.round(p.y) }), page, rect);
  return rect;
}

/**
 * Makes sure the page takes clicks (a click on plain text, sent again until it arrives), then
 * zeroes its counts: a page whose window is not on screen drops a click for a while after it
 * comes to the front (app.click), and a mouse down it dropped would not show as one it was spared.
 */
async function takesClicks() {
  await app.click(page, '#plain');
  await app.poll(() => app.inTab(page, () => (window as any).clicks > 0), { what: 'the plain click' });
  await app.inTab(page, () => { (window as any).clicks = 0; (window as any).downs = 0; });
}

/** ⌥-click where the pointer is (the page's coordinates `p`), ⌥ held. */
const altClick = (p: { x: number; y: number }) => app.eval((ctx, page, p) => {
  const wc = ctx.wc(page)!;
  const at = { x: Math.round(p.x), y: Math.round(p.y), button: 'left' as const, clickCount: 1, modifiers: ['alt'] as any };
  wc.sendInputEvent({ type: 'mouseDown', ...at });
  wc.sendInputEvent({ type: 'mouseUp', ...at });
}, page, p);

/** The hint's lines while it shows; null while it does not. */
const hint = () => app.eval(async (ctx) => {
  for (const view of ctx.win().contentView.children as any[]) {
    const wc = view.webContents;
    if (!wc || wc.isDestroyed() || !wc.getURL().startsWith('data:')) continue;
    const text = await wc.executeJavaScript(`typeof window.setHint === 'function' && document.getElementById('hint').classList.contains('shown') ? document.getElementById('hint').innerText : null`);
    if (text !== null && text !== false) return text as string;
  }
  return null;
});
const hintSays = (what: RegExp) => app.poll(async () => { const t = await hint(); return t !== null && what.test(t) && t; }, { what: `the hint to say ${what}` });

test('nothing shows without ⌥; with it, a link\'s address and the tab it is open in', async () => {
  const target = await app.openTab(server.url('/p/target'));
  await app.eval((ctx, page) => ctx.mgr().switchToTab(page), page);
  await pointAt('#open');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await hint(), null, 'no ⌥, no hint');
  await app.holdAlt(page, true);
  const text = await hintSays(/Open in tab/);
  assert.match(text, new RegExp(`127\\.0\\.0\\.1:${server.port}/p/target`));
  assert.match(text, /Open in tab “target”/);
  assert.match(text, /⌥-click goes to that tab|Alt\+click goes to that tab/);
  assert.ok(target);
  await app.holdAlt(page, false);
  await app.poll(async () => (await hint()) === null, { what: 'the hint to go with ⌥' });
});

test('⌥-click on a link open in a tab goes to that tab; the page gets no click', async () => {
  const target = await app.openTab(server.url('/p/target'));
  await app.eval((ctx, page) => ctx.mgr().switchToTab(page), page);
  await takesClicks();
  const p = await pointAt('#open');
  await app.holdAlt(page, true);
  await hintSays(/goes to that tab/);
  await altClick(p);
  await app.poll(async () => (await app.state()).activeTabId === target, { what: 'the target tab in front' });
  assert.equal(await app.eval((ctx, page) => ctx.wc(page)!.getURL(), page), server.url('/links'), 'the page did not follow the link');
  assert.deepEqual(await app.inTab(page, () => ({ downs: (window as any).downs, clicks: (window as any).clicks })), { downs: 0, clicks: 0 }, 'neither the mouse down nor the click');
});

test('a same-page link: ⌥-click copies it', async () => {
  await app.eval(() => {
    const g = globalThis as any;
    g.__copied = [];
    g.__writeText ??= g.__e2e.electron.clipboard.writeText;
    g.__e2e.electron.clipboard.writeText = async (t: string) => { g.__copied.push(t); };
  });
  try {
    await takesClicks();
    const p = await pointAt('#same');
    await app.holdAlt(page, true);
    const text = await hintSays(/On this page/);
    assert.match(text, /#sec/);
    await altClick(p);
    await app.waitFor(() => (globalThis as any).__copied.length > 0, { what: 'the copy' });
    assert.deepEqual(await app.eval(() => (globalThis as any).__copied), [server.url('/links#sec')]);
    assert.equal(await app.inTab(page, () => location.hash), '', 'the page did not scroll to it');
    assert.deepEqual(await app.inTab(page, () => ({ downs: (window as any).downs, clicks: (window as any).clicks })), { downs: 0, clicks: 0 }, 'neither the mouse down nor the click');
  } finally {
    await app.eval((ctx) => { ctx.electron.clipboard.writeText = (globalThis as any).__writeText; });
  }
});

test('an image: its size, format and alt text; ⌥-click opens it in a background tab', async () => {
  const p = await pointAt('#img');
  await app.holdAlt(page, true);
  const text = await hintSays(/Pixel/);
  assert.match(text, /pixel\.png/);
  assert.match(text, /2 × 1/);
  assert.match(text, /PNG/);
  assert.match(text, /“Pixel”/);
  const count = (await app.state()).tabs.length;
  await altClick(p);
  const s = await app.poll(async () => { const s = await app.state(); return s.tabs.length === count + 1 && s; }, { what: 'the image\'s tab' });
  assert.equal(s.activeTabId, page, 'behind the page');
  assert.ok(s.tabs.some((t) => t.url === server.url('/pixel.png')));
});

test('a heading the page can link to: its #fragment', async () => {
  await pointAt('#sec');
  await app.holdAlt(page, true);
  const text = await hintSays(/#sec/);
  assert.match(text, /copies the link to this section/);
});

test('nothing while the overlay is open', async () => {
  await pointAt('#open');
  await app.hotkey('tab.new');
  await app.poll(async () => (await app.eval((ctx) => ctx.uiMode())) === 'omnibar', { what: 'the omnibar' });
  await app.holdAlt(page, true);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await hint(), null);
});
