/**
 * Sleep and archive (docs/architecture/tab-lifecycle.md). Driven by the methods the timers
 * call and by the palette's Put Other Tabs to Sleep, not by waiting out the timers.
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
  server.route('/form', html('form', '<input id="field" type="text"><textarea id="area"></textarea>'));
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

const hasView = (id: string) => app.eval((ctx, id) => !!ctx.tab(id)?.view, id);

/** Types `text` into the field `selector` of tab `id` with trusted input. */
async function type(id: string, selector: string, text: string) {
  await app.click(id, selector);
  await app.eval((ctx, id, text) => ctx.wc(id)!.insertText(text), id, text);
  await app.poll(async () => (await app.inTab(id, (s) => (document.querySelector(s) as HTMLInputElement).value, selector)) === text, { what: 'the typed text' });
}

describe('sleep', () => {
  test('a hidden tab sleeps: its page closes, it stays in both orderings', async () => {
    const a = await app.openTab(server.url('/p/a'));
    const b = await app.openTab(server.url('/p/b'));
    const before = await app.state();
    assert.equal(await app.eval((ctx, a) => ctx.mgr().sleepTab(a), a), true);
    assert.equal(await hasView(a), false);
    const after = await app.state();
    assert.deepEqual(after.openOrder, before.openOrder);
    assert.deepEqual(after.switchHistory, before.switchHistory);
    assert.equal(after.activeTabId, b);
  });

  test('the tab in front never sleeps', async () => {
    const a = await app.openTab(server.url('/p/a'));
    assert.equal(await app.eval((ctx, a) => ctx.mgr().sleepTab(a), a), false);
    assert.equal(await hasView(a), true);
  });

  test('switching to a sleeping tab loads it again with its history', async () => {
    const a = await app.openTab(server.url('/p/a1'));
    await app.eval((ctx, a, url) => ctx.wc(a)!.loadURL(url), a, server.url('/p/a2'));
    await app.waitForLoad(a);
    await app.openTab(server.url('/p/b'));
    await app.eval((ctx, a) => ctx.mgr().sleepTab(a), a);
    await app.eval((ctx, a) => ctx.mgr().switchToTab(a), a);
    assert.equal(await app.waitForLoad(a), server.url('/p/a2'));
    const h = await app.eval((ctx, a) => {
      const h = ctx.wc(a)!.navigationHistory;
      return { urls: h.getAllEntries().map((e) => e.url), canGoBack: h.canGoBack() };
    }, a);
    assert.deepEqual(h, { urls: [server.url('/p/a1'), server.url('/p/a2')], canGoBack: true });
  });

  test('Put Other Tabs to Sleep keeps the active tab, a tab kept awake and a tab with a draft', async () => {
    const plain = await app.openTab(server.url('/p/plain'));
    const awake = await app.openTab(server.url('/p/awake'));
    await app.eval((ctx, id) => ctx.mgr().setKeepAwake(id, true), awake);
    const draft = await app.openTab(server.url('/form'));
    await type(draft, '#field', 'not sent yet');
    const front = await app.openTab(server.url('/p/front'));

    await app.command('tab.sleepOthers');
    // browser://home and the plain tab sleep.
    const toast = await app.waitForToast('put to sleep');
    assert.match(toast.text, /^2 tabs put to sleep/);
    assert.equal(await hasView(plain), false, 'the plain tab sleeps');
    assert.equal(await hasView(home), false, 'browser://home sleeps');
    assert.equal(await hasView(awake), true, 'kept awake');
    assert.equal(await hasView(draft), true, 'the draft is kept');
    assert.equal(await hasView(front), true, 'the active tab');
    await app.eval((ctx, id) => ctx.mgr().setKeepAwake(id, false), awake);
  });

  test('a field\'s text comes back after sleep', async () => {
    const t = await app.openTab(server.url('/form'));
    await app.commitPageState(t, () => type(t, '#area', 'kept in page state'));
    await app.openTab(server.url('/p/front'));
    // Sleep despite the draft: sleepTab itself does not ask.
    assert.equal(await app.eval((ctx, t) => ctx.mgr().sleepTab(t), t), true);
    await app.eval((ctx, t) => ctx.mgr().switchToTab(t), t);
    await app.waitForLoad(t);
    const value = await app.poll(() => app.inTab(t, () => (document.querySelector('#area') as HTMLTextAreaElement).value), { what: 'the restored text' });
    assert.equal(value, 'kept in page state');
  });
});

describe('archive', () => {
  test('an archived tab leaves the window and is listed with its history', async () => {
    const a = await app.openTab(server.url('/p/a1'));
    await app.eval((ctx, a, url) => ctx.wc(a)!.loadURL(url), a, server.url('/p/a2'));
    await app.waitForLoad(a);
    await app.openTab(server.url('/p/front'));
    assert.equal(await app.eval((ctx, a) => ctx.mgr().archiveTab(a), a), true);
    const s = await app.state();
    assert.equal(s.tabs.some((t) => t.id === a), false);
    assert.equal(s.openOrder.includes(a) || s.switchHistory.includes(a), false);

    const listed: Array<{ id: string; url: string; title: string }> = await app.inOverlay(() => (window as any).browserAPI.archivedTabs());
    const entry = listed.find((e) => e.url === server.url('/p/a2'));
    assert.ok(entry, JSON.stringify(listed));
    assert.equal(entry.title, 'a2');

    // Not offered to ⌘⇧T: the archive has it.
    const count = s.tabs.length;
    await app.command('tab.reopenClosed');
    assert.equal((await app.state()).tabs.length, count);

    // Restored at the end, where it was in its history.
    await app.inOverlay((id) => (window as any).browserAPI.restoreArchivedTab(id), entry.id);
    const restored = await app.waitFor((ctx, count) => ctx.state().tabs.length === count + 1 && ctx.state(), {}, count);
    const id = restored.activeTabId!;
    assert.equal(restored.openOrder.at(-1), id);
    assert.equal(await app.waitForLoad(id), server.url('/p/a2'));
    assert.equal(await app.eval((ctx, id) => ctx.wc(id)!.navigationHistory.canGoBack(), id), true);
    assert.equal((await app.inOverlay(() => (window as any).browserAPI.archivedTabs())).length, 0, 'taken out of the archive');
  });

  test('pinned tabs, tabs kept awake and the active tab are never archived', async () => {
    const pinned = await app.openTab(server.url('/p/pinned'));
    await app.eval((ctx, id) => ctx.mgr().setPinned(id, true), pinned);
    const awake = await app.openTab(server.url('/p/awake'));
    await app.eval((ctx, id) => ctx.mgr().setKeepAwake(id, true), awake);
    const front = await app.openTab(server.url('/p/front'));
    for (const id of [pinned, awake, front]) {
      assert.equal(await app.eval((ctx, id) => ctx.mgr().archiveTab(id), id), false, id);
    }
    await app.eval((ctx, id) => ctx.mgr().setKeepAwake(id, false), awake);
    await app.eval((ctx, id) => ctx.mgr().setPinned(id, false), pinned);
  });
});
