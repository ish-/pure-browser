/**
 * Trackpad gestures: the two-finger swipe of preload-tab.ts (docs/architecture/preloads.md) and
 * pinch zoom (docs/architecture/tabs.md#pinch-zoom). A swipe is a run of CDP wheel events every
 * 16 ms: fingers speeding up, then a steady stretch, then inertia decaying ×0.88, as the trackpad
 * sends them (the preload's thresholds were tuned on the same). A pinch is
 * Input.synthesizePinchGesture. macOS's "Swipe between pages" is stubbed on, so that the user's
 * own setting does not decide. They need the window on screen (needsScreen): they run only with
 * SYGN_E2E_FOCUS=1.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { launch, needsScreen, type App } from './lib/app.ts';
import type { Cdp } from './lib/cdp.ts';
import { html, TestServer } from './lib/server.ts';

let app: App;
let server: TestServer;
let home: string;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  if (needsScreen) return;
  server = await new TestServer().start();
  server.route('/tall', html('tall', '<div style="height: 5000px">tall</div>'));
  server.route('/wide-box', html('wide-box', `
    <div id="box" style="position: fixed; inset: 0; overflow-x: auto"><div style="width: 5000px; height: 10px"></div></div>`));
  app = await launch();
  home = (await app.state()).openOrder[0];
  await swipeSetting(true);
});

after(async () => {
  await app?.quit();
  await server?.stop();
});

let cdp: Cdp | undefined;

beforeEach(async () => {
  if (needsScreen) return;
  cdp?.close();
  cdp = undefined;
  await app.eval((ctx, home) => {
    const m = ctx.mgr();
    m.hideUi();
    for (const id of [...m.openOrder]) if (id !== home) m.closeTab(id, true, false);
    m.switchToTab(home);
  }, home);
});

/** macOS's "Swipe between pages" (System Settings → Trackpad), as main reads it. */
function swipeSetting(on: boolean) {
  return app.eval((ctx, on) => { ctx.electron.systemPreferences.isSwipeTrackingFromScrollEventsEnabled = () => on; }, on);
}

/** A tab at `urls`' last page, with the others behind it in its history (made from main: no gesture needed). */
async function tabWithHistory(...urls: string[]): Promise<string> {
  const id = await app.openTab(urls[0]);
  for (const url of urls.slice(1)) {
    await app.eval((ctx, id, url) => ctx.wc(id)!.loadURL(url), id, url);
    await app.waitForLoad(id);
  }
  return id;
}

async function cdpOf(id: string): Promise<Cdp> {
  cdp?.close();
  cdp = await app.pageCdp(await app.eval((ctx, id) => ctx.wc(id)!.id, id));
  return cdp;
}

/**
 * A two-finger swipe over tab `id`: 'back' moves the page right (negative deltaX), 'forward'
 * left. `fingers`: the deltas while the fingers move; inertia follows. `alt`: ⌥ held, from the
 * first event or from event number `alt` (0-based).
 */
async function swipe(id: string, direction: 'back' | 'forward', opts: { alt?: boolean | number; fingers?: number[]; deltaY?: number } = {}) {
  const session = await cdpOf(id);
  const sign = direction === 'back' ? -1 : 1;
  const fingers = opts.fingers ?? [4, 8, 12, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16];
  // A page hidden by the swipe (another tab came to the front) answers no input events: the rest
  // of the inertia goes nowhere, as it would on the trackpad.
  const altFrom = opts.alt === true ? 0 : typeof opts.alt === 'number' ? opts.alt : Infinity;
  let sent = 0;
  const send = (d: number) => Promise.race([
    session.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel', x: 300, y: 200, deltaX: opts.deltaY ? 0 : sign * d, deltaY: opts.deltaY ? opts.deltaY * (d / 16) : 0,
      modifiers: sent++ >= altFrom ? 1 : 0,
    }),
    sleep(1000).then(() => { throw new Error('connection closed: no answer, the page is hidden'); }),
  ]);
  try {
    for (const d of fingers) { await send(d); await sleep(16); }
    let d = fingers[fingers.length - 1];
    while (d > 1) { d *= 0.88; await send(d); await sleep(16); }
  } catch (err) {
    // The swipe closed the tab (back to the opener) while its inertia was still coming.
    if (!/connection closed/.test(String(err))) throw err;
  }
}

const urlOf = (id: string) => app.eval((ctx, id) => ctx.wc(id)?.getURL(), id);
/** Nothing changes for a while after a gesture: the gesture ends 150 ms after its last event. */
const settle = () => sleep(600);

test('a swipe back goes back, a swipe forward goes forward', { skip: needsScreen }, async () => {
  const t = await tabWithHistory(server.url('/p/one'), server.url('/p/two'));
  await swipe(t, 'back');
  await app.poll(async () => (await urlOf(t)) === server.url('/p/one'), { what: 'back to one' });
  await app.waitForLoad(t);
  await swipe(t, 'forward');
  await app.poll(async () => (await urlOf(t)) === server.url('/p/two'), { what: 'forward to two' });
});

test('a short sideways nudge stays on the page', { skip: needsScreen }, async () => {
  const t = await tabWithHistory(server.url('/p/one'), server.url('/p/two'));
  await swipe(t, 'back', { fingers: [2, 3, 4, 4] });
  await settle();
  assert.equal(await urlOf(t), server.url('/p/two'));
});

test('a vertical scroll scrolls and never navigates', { skip: needsScreen }, async () => {
  const t = await tabWithHistory(server.url('/p/one'), server.url('/tall'));
  await swipe(t, 'back', { deltaY: 16 });
  await settle();
  assert.equal(await urlOf(t), server.url('/tall'));
  assert.ok((await app.inTab(t, () => scrollY)) > 100, 'scrolled');
});

test('a box that can scroll that way under the pointer takes the swipe', { skip: needsScreen }, async () => {
  const t = await tabWithHistory(server.url('/p/one'), server.url('/wide-box'));
  await app.inTab(t, () => { document.getElementById('box')!.scrollLeft = 1000; });
  await swipe(t, 'back');
  await settle();
  assert.equal(await urlOf(t), server.url('/wide-box'), 'stayed');
  assert.ok((await app.inTab(t, () => document.getElementById('box')!.scrollLeft)) < 1000, 'the box scrolled');
});

test('with "Swipe between pages" off in macOS, a swipe does nothing', { skip: needsScreen }, async () => {
  await swipeSetting(false);
  try {
    const t = await tabWithHistory(server.url('/p/one'), server.url('/p/two'));
    await swipe(t, 'back');
    await settle();
    assert.equal(await urlOf(t), server.url('/p/two'));
  } finally {
    await swipeSetting(true);
  }
});

test('back in a tab another tab opened, with nothing behind it, closes it and shows the opener', { skip: needsScreen }, async () => {
  const opener = await app.openTab(server.url('/p/opener'));
  const child = await app.eval((ctx, opener, url) => ctx.mgr().openTab(url, true, opener), opener, server.url('/p/child'));
  await app.waitForLoad(child);
  await swipe(child, 'back');
  await app.poll(async () => { const s = await app.state(); return !s.tabs.some((t) => t.id === child) && s.activeTabId === opener; }, { what: 'the child closed, the opener in front' });
});

test('with ⌥ held, a swipe back goes to the tab before in the timeline', { skip: needsScreen }, async () => {
  const a = await app.openTab(server.url('/p/a'));
  const b = await app.openTab(server.url('/p/b'));
  await swipe(b, 'back', { alt: true });
  await app.poll(async () => (await app.state()).activeTabId === a, { what: 'tab a in front' });
  assert.equal(await urlOf(b), server.url('/p/b'), 'b did not go back in its own history');
});

test('⌥ pressed a moment after the fingers start still moves across tabs', { skip: needsScreen }, async () => {
  const a = await app.openTab(server.url('/p/a'));
  const b = await app.openTab(server.url('/p/b'));
  await swipe(b, 'back', { alt: 1 });
  await app.poll(async () => (await app.state()).activeTabId === a, { what: 'tab a in front' });
});

/** Pinches tab `id` by `scale` at a point, and gives the page's visual zoom after it. */
async function pinch(id: string, scale: number): Promise<number> {
  const session = await cdpOf(id);
  await session.send('Input.synthesizePinchGesture', { x: 300, y: 200, scaleFactor: scale, gestureSourceType: 'mouse' });
  return app.inTab(id, () => visualViewport!.scale);
}

test('a pinch zooms the page visually, up to 3×, also on a page of another site after it', { skip: needsScreen }, async () => {
  const t = await app.openTab(server.url('/tall'));
  const zoomed = await pinch(t, 2);
  assert.ok(Math.abs(zoomed - 2) < 0.15, `scale ${zoomed}`);
  assert.equal(await app.eval((ctx, t) => ctx.wc(t)!.getZoomFactor(), t), 1, 'no page zoom');
  const capped = await pinch(t, 3);
  assert.ok(Math.abs(capped - 3) < 0.05, `capped at 3: ${capped}`);

  // Another site, in another renderer: the limits hold.
  await app.eval((ctx, t, url) => ctx.wc(t)!.loadURL(url), t, server.otherOrigin('/tall'));
  await app.waitForLoad(t);
  assert.equal(await app.inTab(t, () => visualViewport!.scale), 1);
  const again = await pinch(t, 2);
  assert.ok(Math.abs(again - 2) < 0.15, `scale on the other site ${again}`);
});
