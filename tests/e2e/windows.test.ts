/**
 * Several windows: each with its own tabs, overlay and title bar, and what closing one takes with
 * it (docs/architecture/window.md, title-bar.md).
 */
import assert from 'node:assert/strict';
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

/** Opens a window with ⌘N and waits for its overlay and first tab. */
async function newWindow(): Promise<number> {
  const before = await app.eval((ctx) => ctx.windows().length);
  await app.command('window.new');
  await app.waitFor((ctx, n) => {
    const w = ctx.windows()[n];
    return !!w && !ctx.overlay(n).isLoading() && ctx.activeId(n) !== null;
  }, { what: 'the new window' }, before);
  return before;
}

/** The ids of window `i`'s webContents: the overlay and every tab's page. */
const pagesOf = (i: number) => app.eval((ctx, i) => {
  const m = ctx.mgr(i);
  return [m.uiView.webContents.id, ...[...m.tabs.values()].map((t: any) => t.view?.webContents?.id).filter(Boolean)] as number[];
}, i);

describe('windows', () => {
  test('a new window has its own tabs, and its overlay acts on it', async () => {
    const w2 = await newWindow();
    const [s1, s2] = [await app.state(0), await app.state(w2)];
    assert.equal(s2.tabs.length, 1);
    assert.equal(s2.tabs[0].url, 'browser://home');
    // The overlay of window 2 opens the tab there (IPC finds the window by its sender).
    await app.eval((ctx, w2, url) => ctx.overlay(w2).executeJavaScript(`window.browserAPI.openUrl(${JSON.stringify(url)})`), w2, server.url('/p/second'));
    const after2 = await app.waitFor((ctx, w2) => ctx.state(w2).tabs.length === 2 && ctx.state(w2), {}, w2);
    assert.equal(after2.tabs.find((t) => t.id === after2.activeTabId)!.url, server.url('/p/second'));
    assert.deepEqual((await app.state(0)).openOrder, s1.openOrder, 'window 1 is untouched');
    await app.eval((ctx, w2) => ctx.win(w2).close(), w2);
    await app.waitFor((ctx) => ctx.windows().length === 1);
  });

  test('closing a window closes the pages of its overlay and its tabs', async () => {
    const w2 = await newWindow();
    await app.openTab(server.url('/p/a'), w2);
    const b = await app.openTab(server.url('/p/b'), w2);
    // One tab in the background, one in front.
    assert.equal((await app.state(w2)).activeTabId, b);
    const pages = await pagesOf(w2);
    assert.equal(pages.length, 4, 'overlay, home, a, b');
    await app.eval((ctx, w2) => ctx.win(w2).close(), w2);
    await app.waitFor((ctx) => ctx.windows().length === 1);
    const alive = await app.poll(async () => {
      const left = await app.eval((ctx, ids) => ids.filter((id) => {
        const wc = ctx.electron.webContents.fromId(id);
        return wc && !wc.isDestroyed();
      }), pages);
      return left.length === 0 ? 'none' : false;
    }, { what: 'the closed window\'s pages to close' });
    assert.equal(alive, 'none');
  });

  test('⌘⇧T opens a closed window again, with its tabs, as one step', async () => {
    const w2 = await newWindow();
    const a = await app.openTab(server.url('/p/gone-a'), w2);
    const b = await app.openTab(server.url('/p/gone-b'), w2);
    await app.eval((ctx, w2, a) => ctx.mgr(w2).switchToTab(a), w2, a);
    const closed = await app.state(w2);
    await app.eval((ctx, w2) => ctx.win(w2).close(), w2);
    await app.waitFor((ctx) => ctx.windows().length === 1);
    const count = (await app.state()).tabs.length;

    await app.command('tab.reopenClosed');
    const back = await app.waitFor((ctx) => ctx.windows().length === 2 && ctx.state(1), { what: 'the window back' });
    assert.equal((await app.state()).tabs.length, count, 'no tab is added to window 1');
    assert.deepEqual(back.openOrder, closed.openOrder, 'its tabs, ids and order kept');
    assert.equal(back.activeTabId, a);
    assert.ok(back.openOrder.includes(b));
    assert.equal(await app.waitForLoad(a, 1), server.url('/p/gone-a'));
    await app.eval((ctx) => ctx.win(1).close());
    await app.waitFor((ctx) => ctx.windows().length === 1);
  });

  test('each window pins or hides its own title bar, and the session keeps each', async () => {
    const w2 = await newWindow();
    const pinnedIn = (i: number) => app.eval((ctx, i) => ctx.overlay(i).executeJavaScript('window.browserAPI.commandStates()').then((s: any) => s['view.windowControls']), i);
    const tabTop = (i: number) => app.eval((ctx, i) => ctx.tab(ctx.activeId(i)!, i).view.getBounds().y, i);
    const [p1, p2] = [await pinnedIn(0), await pinnedIn(w2)];
    assert.equal(p1, p2, 'a new window takes the mode of the one in front');
    const top2 = await tabTop(w2);

    await app.command('view.windowControls', w2);
    assert.equal(await pinnedIn(w2), !p2);
    assert.equal(await pinnedIn(0), p1, 'window 1 keeps its mode');
    // The pinned strip takes 28 px above the page.
    const moved = await tabTop(w2);
    assert.ok(Math.abs(moved - top2) >= 20, `the page moved (${top2} → ${moved})`);

    const saved = await app.poll(() => {
      const windows = app.readProfileJson('session.json')?.windows;
      return windows?.length === 2 && windows[0].titleBar !== windows[1].titleBar && windows;
    }, { what: 'both modes in session.json' });
    assert.deepEqual(saved.map((w: any) => w.titleBar), [p1 ? 'pinned' : 'auto', p2 ? 'auto' : 'pinned']);
    await app.eval((ctx, w2) => ctx.win(w2).close(), w2);
    await app.waitFor((ctx) => ctx.windows().length === 1);
  });

  test('with "Close the window with its last tab" on (browser://settings), closing the last tab closes the window', async () => {
    const w2 = await newWindow();
    // Off, the default: the last tab closed leaves the window on browser://home.
    await app.eval((ctx, w2) => { const m = ctx.mgr(w2); m.closeTab(m.activeTabId); }, w2);
    const left = await app.waitFor((ctx, w2) => ctx.state(w2).tabs.length === 1 && ctx.state(w2), {}, w2);
    assert.equal(left.tabs[0].url, 'browser://home');
    assert.equal(await app.eval((ctx) => ctx.windows().length), 2);

    // Turned on in the Settings page, as a user does.
    await app.command('view.settings', w2);
    const settingsTab = await app.waitFor((ctx, w2) => ctx.state(w2).tabs.find((t: any) => t.url === 'browser://settings')?.id, { what: 'browser://settings' }, w2);
    await app.waitForLoad(settingsTab, w2);
    // A click on the row's toggle, in the page of window w2's tab.
    const clickToggle = `(() => {
      const row = Array.from(document.querySelectorAll('.Settings__row'))
        .find((r) => r.querySelector('.Settings__row-label')?.textContent === 'Close the window with its last tab');
      const toggle = row && row.querySelector('.Settings__toggle');
      if (!toggle || toggle.classList.contains('--on')) return false;
      toggle.click();
      return true;
    })()`;
    await app.poll(() => app.eval((ctx, id, w2, js) => ctx.wc(id, w2)!.executeJavaScript(js, true), settingsTab, w2, clickToggle), { what: 'the toggle, off' });
    await app.waitFor((ctx) => ctx.settings().closeWindowWithLastTab === true, { what: 'the setting on in main' });
    await app.poll(() => app.readProfileJson('settings.json')?.closeWindowWithLastTab === true, { what: 'the setting saved' });

    try {
      await app.eval((ctx, w2) => { const m = ctx.mgr(w2); for (const id of [...m.openOrder]) m.closeTab(id); }, w2);
      await app.waitFor((ctx) => ctx.windows().length === 1, { what: 'the window to close' });
    } finally {
      await app.eval((ctx) => { ctx.electron.ipcMain.emit('settings:set', {}, 'closeWindowWithLastTab', false); });
    }
  });
});
