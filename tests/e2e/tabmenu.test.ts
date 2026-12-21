/**
 * A row's right-click menu in the tab switcher (docs/architecture/tabs.md#tab-switcher): its items
 * for a tab, an archived one, and what they do to the row's tab, which need not be the one in front.
 * Menu.prototype.popup keeps the menu for the test, which calls its items' click(); the clipboard
 * and the notices are stubbed.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { launch, type App } from './lib/app.ts';
import { TestServer } from './lib/server.ts';

let app: App;
let server: TestServer;
let home: string;

before(async () => {
  server = await new TestServer().start();
  app = await launch();
  home = (await app.state()).openOrder[0];
  await app.eval((ctx) => {
    const g = globalThis as any;
    g.__e2eMenus = [];
    ctx.electron.Menu.prototype.popup = function (this: Electron.Menu) { g.__e2eMenus.push(this); };
    g.__e2eCopied = [];
    ctx.electron.clipboard.writeText = async (text: string) => { g.__e2eCopied.push(text); };
  });
});

after(async () => {
  await app?.quit();
  await server?.stop();
});

let a: string, b: string;

beforeEach(async () => {
  await app.eval((ctx, home) => {
    const m = ctx.mgr();
    m.hideUi();
    for (const id of [...m.openOrder]) if (id !== home) m.closeTab(id, true, false);
    m.switchToTab(home);
    const g = globalThis as any;
    g.__e2eCopied.length = 0;
    g.__e2eToasts = [];
    m.showToast = (text: string, detail?: string) => { g.__e2eToasts.push({ text, detail }); };
  }, home);
  a = await app.openTab(server.url('/p/alpha-page'));
  b = await app.openTab(server.url('/p/beta-page'));
});

const mode = () => app.eval((ctx) => ctx.uiMode());
const selectedRow = () => app.inOverlay(() => document.querySelector<HTMLElement>('.TabSwitcher__item.--selected')?.dataset.tabId ?? null);
const toasts = () => app.eval(() => (globalThis as any).__e2eToasts as Array<{ text: string; detail?: string }>);

async function openSwitcher(command: 'tab.switch' | 'tab.next' = 'tab.switch') {
  await app.hotkey(command);
  await app.poll(async () => (await mode()) === 'tab-switcher' && (await app.inOverlay(() => document.querySelectorAll('.TabSwitcher__item[data-tab-id]').length)) > 0, { what: 'the switcher with rows' });
}

interface Entry { label: string; enabled: boolean; checked: boolean; submenu?: string[] }

/** Right-clicks the row of `id` with trusted input; the menu it shows. */
async function rowMenu(id: string, modifiers: string[] = []): Promise<Entry[]> {
  const point = await app.inOverlay((id) => {
    const r = document.querySelector(`.TabSwitcher__item[data-tab-id="${CSS.escape(id)}"] .TabSwitcher__item-content`)!.getBoundingClientRect();
    return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height / 2) };
  }, id);
  const count = await app.eval(() => (globalThis as any).__e2eMenus.length as number);
  await app.eval((ctx, p, modifiers) => {
    const wc = ctx.overlay();
    const base = { x: p.x, y: p.y, button: 'right', clickCount: 1, modifiers } as const;
    wc.sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y, modifiers: modifiers as any });
    wc.sendInputEvent({ ...base, type: 'mouseDown' } as any);
    wc.sendInputEvent({ ...base, type: 'mouseUp' } as any);
  }, point, modifiers);
  return app.poll(() => app.eval((ctx, count) => {
    const menus = (globalThis as any).__e2eMenus as Electron.Menu[];
    if (menus.length <= count) return null;
    return menus[menus.length - 1].items.map((i) => ({
      label: i.type === 'separator' ? '-' : i.label,
      enabled: i.enabled,
      checked: i.checked,
      ...(i.submenu ? { submenu: i.submenu.items.map((s) => (s.type === 'separator' ? '-' : s.label)) } : {}),
    }));
  }, count), { what: `the menu of row ${id}` });
}

/** Clicks the item `label` of the last menu, or `sub` in its submenu. */
const choose = (label: string, sub?: string) => app.eval((ctx, label, sub) => {
  const menus = (globalThis as any).__e2eMenus as Electron.Menu[];
  let item = menus[menus.length - 1].items.find((i) => i.label === label);
  if (item && sub) item = item.submenu?.items.find((i) => i.label === sub);
  if (!item) throw new Error(`no item ${label}${sub ? ' → ' + sub : ''}`);
  (item as any).click();
}, label, sub);

const item = (items: Entry[], label: string) => items.find((i) => i.label === label)!;

test("a tab's row: every action on a tab; the row becomes the selected one", async () => {
  await openSwitcher();
  const items = await rowMenu(a);
  assert.deepEqual(items.map((i) => i.label), [
    'Reload', '-',
    'Pin Tab', 'Mute Tab', 'Keep Awake', 'Put to Sleep', 'Share with Agents', '-',
    'Move to Space', 'Move to New Window', 'Move to Other Window', '-',
    'Copy URL', 'Copy as Markdown Link', 'Site Settings', '-',
    'Close Tab',
  ]);
  assert.equal(item(items, 'Move to Space').enabled, false, 'no other space');
  assert.equal(item(items, 'Put to Sleep').enabled, true);
  await app.poll(async () => (await selectedRow()) === a, { what: 'row a selected' });
  // The tab in front cannot sleep; it is the switcher's, and stays open
  assert.equal(item(await rowMenu(b), 'Put to Sleep').enabled, false);
  assert.equal(await mode(), 'tab-switcher');
});

test('Keep Awake: checked in the menu and said in the row; the cup is gone from the row', async () => {
  await openSwitcher();
  await rowMenu(a);
  await choose('Keep Awake');
  await app.waitFor((ctx, a) => ctx.tab(a)?.keepAwake === true, {}, a);
  await app.poll(() => app.inOverlay((a) => document.querySelector(`[data-tab-id="${a}"] .TabSwitcher__item-awake`)?.textContent ?? null, a), { what: 'the row to say kept awake' });
  assert.equal(await app.inOverlay(() => document.querySelectorAll('.TabSwitcher__item-action').length / document.querySelectorAll('.TabSwitcher__item[data-tab-id]').length), 3, 'pin, mute, close');
  const items = await rowMenu(a);
  assert.equal(item(items, 'Keep Awake').checked, true);
  assert.equal(item(items, 'Put to Sleep').enabled, false);
  await choose('Keep Awake');
  await app.waitFor((ctx, a) => !ctx.tab(a)?.keepAwake, {}, a);
});

test('Put to Sleep closes the page of a tab not in front; Reload reloads one that is not', async () => {
  await openSwitcher();
  await app.inTab(a, () => { (window as any).__mark = 1; });
  await rowMenu(a);
  await choose('Reload');
  await app.poll(() => app.inTab(a, () => (window as any).__mark === undefined && document.readyState === 'complete').catch(() => false), { what: 'tab a reloaded' });
  await rowMenu(a);
  await choose('Put to Sleep');
  await app.waitFor((ctx, a) => ctx.tab(a) && !ctx.tab(a).view, {}, a);
  assert.equal(item(await rowMenu(a), 'Reload').enabled, false, 'asleep: nothing to reload');
  assert.equal((await app.state()).activeTabId, b);
});

test('Pin, Mute and Close act on the row, not on the tab in front', async () => {
  await openSwitcher();
  /** The list as drawn: the next right click aims at the row where it is now. */
  const pinnedSection = (shown: boolean) => app.poll(() => app.inOverlay((a) => {
    const first = document.querySelector<HTMLElement>('.TabSwitcher__item[data-tab-id]')?.dataset.tabId;
    return !!document.querySelector('.TabSwitcher__section') && first === a;
  }, a).then((on) => on === shown), { what: shown ? 'a in the Pinned section' : 'no Pinned section' });
  await rowMenu(a);
  await choose('Pin Tab');
  await pinnedSection(true);
  await rowMenu(a);
  await choose('Mute Tab');
  await app.waitFor((ctx, a) => !!ctx.tab(a)?.pinned && ctx.tab(a)?.muted === true, {}, a);
  assert.equal(item(await rowMenu(a), 'Unpin Tab').enabled, true);
  await choose('Unpin Tab');
  await pinnedSection(false);
  await rowMenu(a);
  await choose('Close Tab');
  await app.waitFor((ctx, a) => !ctx.tab(a), {}, a);
  const s = await app.state();
  assert.equal(s.activeTabId, b);
  assert.equal(s.tabs.find((t: { id: string }) => t.id === b)?.pinned, undefined);
  assert.equal(await mode(), 'tab-switcher');
});

test('Copy URL and Copy as Markdown Link copy the row\'s page, with the commands\' notices', async () => {
  await openSwitcher();
  await rowMenu(a);
  await choose('Copy URL');
  await rowMenu(a);
  await choose('Copy as Markdown Link');
  const url = server.url('/p/alpha-page');
  await app.waitFor(() => (globalThis as any).__e2eCopied.length === 2);
  const title = await app.eval((ctx, a) => ctx.tab(a).title as string, a);
  assert.deepEqual(await app.eval(() => (globalThis as any).__e2eCopied), [url, `[${title}](${url})`]);
  assert.deepEqual((await toasts()).map((t) => t.text), ['URL copied', 'Markdown link copied']);
});

test('Share with Agents shares the row\'s tab; again stops', async () => {
  await openSwitcher();
  await rowMenu(a);
  await choose('Share with Agents');
  await app.poll(() => app.inOverlay((a) => !!document.querySelector(`[data-tab-id="${a}"] .TabSwitcher__item-icon.--agent-on`), a), { what: 'row a shared' });
  assert.equal((await toasts())[0]?.text, 'Tab shared with agents');
  await rowMenu(a);
  await choose('Stop Sharing with Agents');
  await app.poll(() => app.inOverlay((a) => !document.querySelector(`[data-tab-id="${a}"] .TabSwitcher__item-icon.--agent-on`), a), { what: 'row a no longer shared' });
});

test('Site Settings opens the row\'s site, after its tab', async () => {
  await openSwitcher();
  await rowMenu(a);
  await choose('Site Settings');
  await app.waitFor((ctx, a) => {
    const s = ctx.state();
    const i = s.openOrder.indexOf(a);
    return s.tabs.find((t: { id: string }) => t.id === s.openOrder[i + 1])?.url.startsWith('browser://site-settings?site=');
  }, {}, a);
});

test('Move to New Window takes the row\'s tab there with its page', async () => {
  await openSwitcher();
  await app.inTab(a, () => { (window as any).__mark = 1; });
  await rowMenu(a);
  await choose('Move to New Window');
  await app.waitFor((ctx) => ctx.windows().length === 2);
  await app.waitFor((ctx, a) => ctx.mgr(1).tabs.has(a), {}, a);
  assert.equal(await app.eval((ctx, a) => ctx.mgr(1).tabs.get(a).view.webContents.executeJavaScript('window.__mark'), a), 1);
  assert.equal(await mode(), 'hidden');
  await app.eval((ctx) => ctx.win(1).close());
  await app.waitFor((ctx) => ctx.windows().length === 1);
});

test('an archived row: open again, copy, remove', async () => {
  await app.eval((ctx, a) => ctx.mgr().archiveTab(a), a);
  await openSwitcher();
  await app.type('overlay', 'alpha');
  const id = await app.poll(() => app.inOverlay(() => document.querySelector<HTMLElement>('.TabSwitcher__item[data-tab-id^="archived:"]')?.dataset.tabId ?? null), { what: 'the archived row' });
  const items = await rowMenu(id);
  assert.deepEqual(items.map((i) => i.label), ['Open Again', '-', 'Copy URL', 'Copy as Markdown Link', '-', 'Remove from Archive']);
  await choose('Copy URL');
  await app.waitFor(() => (globalThis as any).__e2eCopied.length === 1);
  assert.equal(await app.eval(() => (globalThis as any).__e2eCopied[0]), server.url('/p/alpha-page'));
  await rowMenu(id);
  await choose('Remove from Archive');
  await app.poll(() => app.inOverlay((id) => !document.querySelector(`[data-tab-id="${id}"]`), id), { what: 'the archived row gone' });
});

test('in the Ctrl+Tab list a right click (Ctrl is held) switches to the tab, as before', async () => {
  await openSwitcher('tab.next');
  const count = await app.eval(() => (globalThis as any).__e2eMenus.length as number);
  const point = await app.inOverlay((id) => {
    const r = document.querySelector(`.TabSwitcher__item[data-tab-id="${CSS.escape(id)}"] .TabSwitcher__item-content`)!.getBoundingClientRect();
    return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height / 2) };
  }, home);
  await app.eval((ctx, p) => {
    const base = { x: p.x, y: p.y, button: 'right', clickCount: 1, modifiers: ['control'] } as const;
    ctx.overlay().sendInputEvent({ ...base, type: 'mouseDown' } as any);
    ctx.overlay().sendInputEvent({ ...base, type: 'mouseUp' } as any);
  }, point);
  await app.poll(async () => (await app.state()).activeTabId === home, { what: 'home in front' });
  assert.equal(await app.eval(() => (globalThis as any).__e2eMenus.length as number), count, 'no menu');
});

// Last: the space it makes stays for the tests after it
test('Move to Space lists the other spaces and moves the tab to the one chosen', async () => {
  const first = await app.eval((ctx) => ctx.mgr().space.id as string);
  await app.inOverlay(() => (window as any).browserAPI.spacesNew());
  await app.waitFor((ctx, first) => ctx.mgr().space.id !== first, {}, first);
  const second = await app.eval((ctx) => ctx.mgr().space.id as string);
  await app.inOverlay((second) => (window as any).browserAPI.spacesEdit(second, { name: 'Work', icon: '🛠' }), second);
  await app.inOverlay((first) => (window as any).browserAPI.spacesShow(first), first);
  await app.waitFor((ctx, first) => ctx.mgr().space.id === first, {}, first);
  await openSwitcher();
  const items = await rowMenu(a);
  assert.deepEqual(item(items, 'Move to Space').submenu, ['🛠  Work']);
  await choose('Move to Space', '🛠  Work');
  await app.waitFor((_ctx, second, a) => (globalThis as any).__sygnE2E.spaces().find((s: any) => s.space.id === second)?.hasTab(a), {}, second, a);
  assert.deepEqual((await toasts()).map((t) => t.text), ['Moved to Work']);
  assert.equal(await mode(), 'tab-switcher');
});
