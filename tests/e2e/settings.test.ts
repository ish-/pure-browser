/**
 * browser://settings: the search in its header (src/renderer/components/Settings/settingsSearch.tsx,
 * docs/architecture/settings-and-search.md).
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { launch, type App } from './lib/app.ts';

let app: App;
let tab: string;

before(async () => {
  app = await launch();
  await app.command('view.settings');
  tab = (await app.state()).activeTabId!;
  await app.poll(() => app.inTab(tab, () => !!document.querySelector('.Settings__search-input')), { what: 'the settings page' });
});

after(async () => {
  await app?.quit();
});

/** Empties the search, as the clear button does. */
const clear = () => app.inTab(tab, () => {
  const input = document.querySelector<HTMLInputElement>('.Settings__search-input')!;
  input.value = '';
  input.dispatchEvent(new InputEvent('input', { bubbles: true }));
});

beforeEach(clear);

/** What the page shows: headings of sections, labels of rows, marked text, dimmed sections in the sidebar. */
const shown = () => app.inTab(tab, () => {
  const visible = (el: Element) => (el as HTMLElement).offsetParent !== null;
  const texts = (selector: string) => Array.from(document.querySelectorAll(selector)).filter(visible).map((el) => el.textContent?.trim() ?? '');
  return {
    sections: texts('.Settings__content > div > .Settings__section > .Settings__section-title'),
    rows: texts('.Settings__row-label'),
    marks: texts('.Settings__mark'),
    dimmed: texts('.Settings__nav-item.--no-match'),
    commands: texts('.KeyBindings__title'),
    noResults: texts('.Settings__no-results'),
  };
});

async function search(text: string) {
  await app.type(tab, text);
  await app.poll(async () => (await app.inTab(tab, () => document.querySelector<HTMLInputElement>('.Settings__search-input')!.value)) === text, { what: 'the typed text' });
}

describe('settings search', () => {
  test('the page opens with the cursor in the search', async () => {
    assert.equal(await app.inTab(tab, () => document.activeElement?.className), 'Settings__search-input');
  });

  test('rows of every section that match, their matches marked; the other sections dimmed', async () => {
    await search('zoom');
    const s = await app.poll(async () => { const s = await shown(); return s.rows.includes('Page zoom') && s; }, { what: 'Page zoom' });
    assert.deepEqual(s.rows, ['Page zoom']);
    assert.deepEqual(s.sections, ['Appearance']);
    assert.deepEqual(s.marks, ['zoom', 'zoom']);
    assert.ok(s.dimmed.includes('General') && !s.dimmed.includes('Appearance'), String(s.dimmed));
  });

  test('commands, and the title bar\'s buttons, alone under their headings', async () => {
    await search('reload');
    const s = await app.poll(async () => { const s = await shown(); return s.commands.length > 0 && s; }, { what: 'the commands' });
    assert.deepEqual(s.commands, ['Reload', 'Reload, Bypassing the Cache']);
    assert.deepEqual(s.sections, ['Appearance', 'Keyboard Shortcuts']);
    assert.deepEqual(s.rows, ['Title bar buttons']);
    const buttons = await app.inTab(tab, () => Array.from(document.querySelectorAll('.Settings__tb-label')).map((el) => el.textContent));
    assert.deepEqual(buttons, ['Reload']);
  });

  test('a section\'s title shows all of it', async () => {
    await search('downloads');
    const s = await app.poll(async () => { const s = await shown(); return s.sections.includes('Downloads') && s; }, { what: 'Downloads' });
    // "Ask where…" has no "downloads" of its own; "Clear data on exit" does, in Privacy.
    assert.deepEqual(s.rows.slice(-2), ['Download location', 'Ask where to save each file']);
    assert.ok(s.rows.includes('Clear data on exit') && !s.rows.includes('Theme'), String(s.rows));
  });

  test('a group\'s title shows its rows and its heading; others only what matches', async () => {
    await search('freeze');
    const s = await app.poll(async () => { const s = await shown(); return s.rows.includes('Freeze inactive tabs') && s; }, { what: 'Freeze' });
    assert.ok(!s.rows.includes('Put inactive tabs to sleep'), String(s.rows));
    assert.ok(await app.inTab(tab, () => Array.from(document.querySelectorAll('.Settings__subsection-title')).map((h) => h.textContent).join() === 'Freeze'));
  });

  test('nothing found says so; Escape empties the search and shows the section again', async () => {
    await search('qwxyzzy');
    await app.poll(async () => (await shown()).noResults.length === 1, { what: 'No settings match' });
    await app.press(tab, 'Escape');
    const s = await app.poll(async () => { const s = await shown(); return s.noResults.length === 0 && s; }, { what: 'the search emptied' });
    assert.deepEqual(s.sections, ['General']);
    assert.deepEqual(s.dimmed, []);
  });

  test('a click on a section in the sidebar leaves the search for it', async () => {
    await search('zoom');
    await app.poll(async () => (await shown()).rows.includes('Page zoom'), { what: 'Page zoom' });
    await app.inTab(tab, () => Array.from(document.querySelectorAll<HTMLElement>('.Settings__nav-item')).find((el) => el.textContent?.trim() === 'Performance')!.click());
    const s = await app.poll(async () => { const s = await shown(); return s.sections[0] === 'Performance' && s; }, { what: 'Performance' });
    assert.deepEqual(s.sections, ['Performance']);
    assert.equal(await app.inTab(tab, () => document.querySelector<HTMLInputElement>('.Settings__search-input')!.value), '');
  });
});
