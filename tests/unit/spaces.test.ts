/**
 * How a saved session becomes spaces and windows (src/main/spaces.ts): a session from before spaces
 * turns each window into an unnamed space, and what does not fit together is left out.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { readSession, type SessionData } from '../../src/main/spaces.ts';
import { cleanSpaceColor, SPACE_COLORS } from '../../src/shared/spaceColors.ts';

const bounds = { x: 0, y: 0, width: 800, height: 600 };
const tab = (id: string, url = `https://${id}.test/`) => ({ id, url, title: id });
const tabs = (...ids: string[]) => ({
  tabs: ids.map((id) => tab(id)),
  openOrder: ids,
  switchHistory: ids,
  activeTabId: ids[0] ?? null,
});

describe('readSession', () => {
  test('a session from before spaces: each window becomes an unnamed space it shows', () => {
    const { spaces, windows } = readSession({
      windows: [
        { ...tabs('tab-0', 'tab-1'), bounds, titleBar: 'auto' },
        { ...tabs('tab-0'), bounds },
        { ...tabs(), bounds },
      ],
    } as SessionData);
    assert.equal(spaces.length, 2, 'a window without tabs is left out');
    assert.equal(windows.length, 2);
    assert.ok(spaces.every((s) => s.name === undefined), 'unnamed');
    assert.notEqual(spaces[0].id, spaces[1].id);
    assert.deepEqual(windows.map((w) => w.spaceId), spaces.map((s) => s.id));
    assert.equal(windows[0].titleBar, 'auto');
    const ids = spaces.flatMap((s) => s.tabs.map((t) => t.id));
    assert.equal(new Set(ids).size, 3, 'tab ids unique across the spaces');
    assert.deepEqual(spaces[1].openOrder, [spaces[1].tabs[0].id], 'orderings follow a renamed tab');
    assert.equal(spaces[1].activeTabId, spaces[1].tabs[0].id);
  });

  test('spaces and the windows that show them', () => {
    const { spaces, windows } = readSession({
      spaces: [
        { id: 'space-3', name: 'Work', icon: '💼', ...tabs('tab-5') },
        { id: 'space-4', ...tabs('tab-6') },
        { id: 'space-7', name: 'Empty', ...tabs() },
        { id: 'space-8', ...tabs() },
      ],
      windows: [{ bounds, spaceId: 'space-4' }],
    });
    assert.deepEqual(spaces.map((s) => s.id), ['space-3', 'space-4', 'space-7'], 'an unnamed space with no tabs and no window is left out');
    assert.equal(spaces[0].name, 'Work');
    assert.equal(spaces[0].icon, '💼');
    assert.deepEqual(windows, [{ bounds, titleBar: undefined, spaceId: 'space-4' }]);
  });

  test('a window whose space is missing, or shown already, is left out', () => {
    const { spaces, windows } = readSession({
      spaces: [{ id: 'space-1', ...tabs('tab-1') }, { id: 'space-2', ...tabs() }],
      windows: [
        { bounds, spaceId: 'space-1' },
        { bounds, spaceId: 'space-1' },
        { bounds, spaceId: 'space-9' },
        { bounds, spaceId: 'space-2' },
      ],
    });
    assert.deepEqual(windows.map((w) => w.spaceId), ['space-1', 'space-2']);
    assert.deepEqual(spaces.map((s) => s.id), ['space-1', 'space-2'], 'an empty unnamed space a window shows stays');
  });

  test('tabs that share an id across spaces get new ids; a space id given twice counts once', () => {
    const { spaces } = readSession({
      spaces: [
        { id: 'space-1', ...tabs('tab-1') },
        { id: 'space-2', ...tabs('tab-1', 'tab-2') },
        { id: 'space-1', ...tabs('tab-3') },
      ],
    });
    assert.deepEqual(spaces.map((s) => s.id), ['space-1', 'space-2']);
    const ids = spaces.flatMap((s) => s.tabs.map((t) => t.id));
    assert.equal(new Set(ids).size, ids.length);
  });

  test('new space ids pass the ids read', () => {
    const { spaces } = readSession({
      spaces: [{ id: 'space-40', ...tabs('tab-1') }],
      windows: [{ ...tabs('tab-2'), bounds }],
    } as SessionData);
    assert.equal(spaces[1].id, 'space-41');
  });

  test('nothing to read', () => {
    assert.deepEqual(readSession({}), { spaces: [], windows: [] });
    assert.deepEqual(readSession({ windows: null, spaces: 'x' } as unknown as SessionData), { spaces: [], windows: [] });
  });
});

describe('cleanSpaceColor', () => {
  test('#rrggbb in lower case; anything else is no colour', () => {
    assert.equal(cleanSpaceColor(' #3D7EDE '), '#3d7ede');
    for (const bad of ['red', '#fff', '#3d7ede80', '', undefined, null, 42]) assert.equal(cleanSpaceColor(bad), '', String(bad));
    for (const c of SPACE_COLORS) assert.equal(cleanSpaceColor(c.hex), c.hex, `${c.name} is kept as it is`);
  });
});
