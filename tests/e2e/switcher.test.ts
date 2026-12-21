/**
 * The tab switcher's keyboard (docs/architecture/tabs.md#tab-switcher): ⌘P lists the tabs in
 * open order and filters as you type, Ctrl+Tab walks them in MRU order and switches when Ctrl is
 * let go, the arrows move the selection, Enter and Escape, Alt+↑/↓ move a tab. The row of spaces
 * and dragging are in workspaces.test.ts.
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
});

after(async () => {
  await app?.quit();
  await server?.stop();
});

let a: string, b: string, c: string;

beforeEach(async () => {
  await app.eval((ctx, home) => {
    const m = ctx.mgr();
    m.hideUi();
    for (const id of [...m.openOrder]) if (id !== home) m.closeTab(id, true, false);
    m.switchToTab(home);
  }, home);
  // Opened in this order, so MRU is c, b, a, home.
  a = await app.openTab(server.url('/p/alpha-page'));
  b = await app.openTab(server.url('/p/beta-page'));
  c = await app.openTab(server.url('/p/gamma-page'));
});

const mode = () => app.eval((ctx) => ctx.uiMode());
/** The switcher's rows, top to bottom, and the selected one. */
const rows = () => app.inOverlay(() => ({
  ids: Array.from(document.querySelectorAll<HTMLElement>('.TabSwitcher__item[data-tab-id]')).map((li) => li.dataset.tabId!),
  selected: document.querySelector<HTMLElement>('.TabSwitcher__item.--selected')?.dataset.tabId ?? null,
}));
/** Waits for the switcher's rows to be `ids`, with `selected` selected. */
const rowsAre = (ids: string[], selected: string) =>
  app.poll(async () => { const r = await rows(); return JSON.stringify(r) === JSON.stringify({ ids, selected }) && r; }, { what: `rows ${ids} with ${selected} selected` });

/** Opens the switcher as ⌘P or Ctrl+Tab does. */
async function openSwitcher(command: 'tab.switch' | 'tab.next') {
  await app.hotkey(command);
  await app.poll(async () => (await mode()) === 'tab-switcher' && (await rows()).ids.length > 0, { what: 'the switcher with rows' });
}

test('⌘P lists the tabs in open order, the tab in front selected', async () => {
  await openSwitcher('tab.switch');
  await rowsAre([home, a, b, c], c);
});

test('typing filters by words; Enter switches to the match and closes the switcher', async () => {
  await openSwitcher('tab.switch');
  await app.poll(() => app.inOverlay(() => document.activeElement?.classList.contains('TabSwitcher__input')), { what: 'the input focused' });
  await app.type('overlay', 'beta');
  // The tab, then the row that searches for the text.
  await app.poll(async () => JSON.stringify((await rows()).ids) === JSON.stringify([b, 'search:']), { what: 'beta alone, then Search' });
  await app.press('overlay', 'Enter');
  await app.poll(async () => (await mode()) === 'hidden', { what: 'the switcher to close' });
  assert.equal((await app.state()).activeTabId, b);
});

test('the arrows move the selection; Enter switches to it', async () => {
  await openSwitcher('tab.switch');
  await rowsAre([home, a, b, c], c);
  await app.press('overlay', 'Up');
  await app.press('overlay', 'Up');
  await rowsAre([home, a, b, c], a);
  await app.press('overlay', 'Enter');
  await app.poll(async () => (await app.state()).activeTabId === a, { what: 'tab a in front' });
});

test('Escape closes the switcher and switches to nothing', async () => {
  await openSwitcher('tab.switch');
  await app.press('overlay', 'Up');
  await app.press('overlay', 'Escape');
  await app.poll(async () => (await mode()) === 'hidden', { what: 'the switcher to close' });
  assert.equal((await app.state()).activeTabId, c);
});

test('Ctrl+Tab lists the tabs in MRU order on the one before; again goes one further; letting go of Ctrl switches', async () => {
  await openSwitcher('tab.next');
  await rowsAre([c, b, a, home], b);
  // Ctrl+Tab again while the switcher is open: the next row.
  await app.hotkey('tab.next');
  await rowsAre([c, b, a, home], a);
  await app.eval((ctx) => ctx.overlay().sendInputEvent({ type: 'keyUp', keyCode: 'Control' }));
  await app.poll(async () => (await mode()) === 'hidden', { what: 'the switcher to close' });
  const s = await app.state();
  assert.equal(s.activeTabId, a);
  assert.deepEqual(s.switchHistory, [a, c, b, home]);
});

test('Ctrl+Tab wraps around past the last row', async () => {
  await openSwitcher('tab.next');
  for (let i = 0; i < 3; i++) await app.hotkey('tab.next');
  await rowsAre([c, b, a, home], c);
});

test('Alt+↓ and Alt+↑ move the selected tab in open order', async () => {
  await openSwitcher('tab.switch');
  await app.press('overlay', 'Up');
  await app.press('overlay', 'Up');
  await rowsAre([home, a, b, c], a);
  await app.press('overlay', 'Down', ['alt']);
  await app.poll(async () => JSON.stringify((await app.state()).openOrder) === JSON.stringify([home, b, a, c]), { what: 'a after b' });
  await rowsAre([home, b, a, c], a);
  // Each move redraws the list from main's answer: the next press waits for it.
  await app.press('overlay', 'Up', ['alt']);
  await rowsAre([home, a, b, c], a);
  await app.press('overlay', 'Up', ['alt']);
  await rowsAre([a, home, b, c], a);
  assert.deepEqual((await app.state()).openOrder, [a, home, b, c]);
});
