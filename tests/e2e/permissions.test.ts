/**
 * Site permissions: the prompt, remembered and per-session decisions, Settings
 * (docs/architecture/site-permissions.md). The native prompt is replaced by a stub that records it.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { launch, type App } from './lib/app.ts';
import { html, TestServer } from './lib/server.ts';

let app: App;
let server: TestServer;
let home: string;

const ALLOW = 0;
const BLOCK = 1;

before(async () => {
  server = await new TestServer().start();
  server.route('/page', html('page'));
  server.route('/embeds', html('embeds', `<iframe id="frame" allow="geolocation"></iframe>`));
  server.route('/geo', html('geo', `<script>
    window.ask = () => new Promise((resolve) => navigator.geolocation.getCurrentPosition(
      () => resolve('granted'), (e) => resolve(e.code === e.PERMISSION_DENIED ? 'denied' : 'granted')));
  </script>`));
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
  await app.inOverlay(() => (window as any).browserAPI.permissionsClear());
});

/** Asks for notifications from tab `id`'s page; resolves to 'granted' or 'denied'. */
const askNotifications = (id: string) => app.inTab(id, () => Notification.requestPermission());
const site = () => server.url('').replace(/\/$/, '');

describe('the prompt', () => {
  test('Allow with Remember grants, is saved, and is not asked again', async () => {
    await app.stubDialogs([{ response: ALLOW, checkboxChecked: true }]);
    const t = await app.openTab(server.url('/page'));
    assert.equal(await askNotifications(t), 'granted');
    const dialogs = await app.dialogs();
    assert.equal(dialogs.length, 1);
    assert.match(dialogs[0].message, /wants to/);
    assert.deepEqual(dialogs[0].buttons, ['Allow', 'Block']);

    assert.equal(await askNotifications(t), 'granted');
    assert.equal((await app.dialogs()).length, 1, 'not asked again');
    const saved = await app.poll(() => app.readProfileJson('site-permissions.json')?.[site()], { what: 'site-permissions.json' });
    assert.equal(saved.notifications, 'allow');
  });

  test('Block without Remember holds for the session only and is not saved', async () => {
    await app.stubDialogs([{ response: BLOCK, checkboxChecked: false }]);
    const t = await app.openTab(server.url('/page'));
    assert.equal(await askNotifications(t), 'denied');
    assert.equal(await askNotifications(t), 'denied');
    assert.equal((await app.dialogs()).length, 1);
    const listed = await app.inOverlay(() => (window as any).browserAPI.permissionsList());
    assert.deepEqual(listed.map((e: any) => [e.origin, e.key, e.decision, e.remembered]), [[site(), 'notifications', 'block', false]]);
    assert.equal(app.readProfileJson('site-permissions.json')?.[site()]?.notifications, undefined);
  });

  test('two requests at once show one prompt', async () => {
    await app.stubDialogs([{ response: ALLOW, checkboxChecked: true }]);
    const t = await app.openTab(server.url('/page'));
    const both = await app.inTab(t, () => Promise.all([Notification.requestPermission(), Notification.requestPermission()]));
    assert.deepEqual(both, ['granted', 'granted']);
    assert.equal((await app.dialogs()).length, 1);
  });

  test('a cross-origin iframe asks on behalf of the page, which the prompt says', async () => {
    await app.stubDialogs([{ response: BLOCK, checkboxChecked: false }]);
    const t = await app.openTab(server.url('/embeds'));
    // The frame is on localhost, the page on 127.0.0.1: another site.
    await app.inTab(t, (src) => new Promise<void>((resolve) => {
      const f = document.getElementById('frame') as HTMLIFrameElement;
      f.onload = () => resolve();
      f.src = src;
    }), server.otherOrigin('/geo'));
    const result = await app.eval(async (ctx, t) => {
      const frame = ctx.wc(t)!.mainFrame.frames[0];
      return frame.executeJavaScript('window.ask()', true);
    }, t);
    assert.equal(result, 'denied');
    const [dialog] = await app.dialogs();
    assert.ok(dialog, 'asked');
    assert.match(dialog.message, /127\.0\.0\.1/, 'in the name of the page');
    assert.match(dialog.detail ?? '', /Asked by localhost:\d+, embedded in this page\./);
  });
});

describe('Settings', () => {
  test('a decision set in Settings is used without asking, and forgetting it asks again', async () => {
    await app.stubDialogs([{ response: ALLOW, checkboxChecked: false }]);
    await app.inOverlay((origin) => (window as any).browserAPI.permissionsSet(origin, 'notifications', 'block'), site());
    const t = await app.openTab(server.url('/page'));
    assert.equal(await askNotifications(t), 'denied');
    assert.equal((await app.dialogs()).length, 0);

    await app.inOverlay((origin) => (window as any).browserAPI.permissionsSet(origin, 'notifications', null), site());
    assert.equal(await askNotifications(t), 'granted');
    assert.equal((await app.dialogs()).length, 1);
  });

  test('permissions.query reads an undecided permission as prompt or denied, never asks', async () => {
    await app.stubDialogs();
    const t = await app.openTab(server.url('/page'));
    const state = await app.inTab(t, async () => (await navigator.permissions.query({ name: 'notifications' })).state);
    assert.notEqual(state, 'granted');
    assert.equal((await app.dialogs()).length, 0);
  });
});
