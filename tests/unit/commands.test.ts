/**
 * The command registry and accelerators (src/shared/commands.ts, docs/architecture/commands.md).
 */
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import {
  checkBindable, commandAccelerator, COMMANDS, defaultAccelerator, heldKeysOf, isCommandId,
  normalizeAccelerator, paletteCommands, parseAccelerator, setKeyBindings, type CommandId,
} from '../../src/shared/commands.ts';

const ids = Object.keys(COMMANDS) as CommandId[];

describe('the registry', () => {
  for (const isMac of [true, false]) {
    test(`no two commands have the same default keys (${isMac ? 'macOS' : 'elsewhere'})`, () => {
      const owners = new Map<string, CommandId>();
      for (const id of ids) {
        const acc = defaultAccelerator(id, isMac);
        if (!acc) continue;
        const key = normalizeAccelerator(acc, isMac);
        assert.equal(owners.get(key), undefined, `${id} and ${owners.get(key)} both have ${acc}`);
        owners.set(key, id);
      }
    });

    test(`every default key could be bound by the user (${isMac ? 'macOS' : 'elsewhere'})`, () => {
      for (const id of ids) {
        const acc = defaultAccelerator(id, isMac);
        if (acc) assert.equal(checkBindable(acc, isMac), 'ok', `${id}: ${acc}`);
      }
    });
  }

  test('every command has a title and a category', () => {
    for (const id of ids) {
      const spec = COMMANDS[id] as { title: string; category: string };
      assert.ok(spec.title.trim(), id);
      assert.ok(spec.category.trim(), id);
    }
  });

  test('the palette leaves out hidden commands, and macOS-only ones elsewhere', () => {
    assert.ok(!paletteCommands(true).includes('tab.next'));
    for (const id of paletteCommands(false)) assert.notEqual((COMMANDS[id] as { macOnly?: boolean }).macOnly, true, id);
  });

  test('isCommandId', () => {
    assert.equal(isCommandId('tab.close'), true);
    assert.equal(isCommandId('toString'), false);
    assert.equal(isCommandId(42), false);
  });
});

describe('accelerators', () => {
  test('CmdOrCtrl is ⌘ on macOS and Ctrl elsewhere', () => {
    assert.deepEqual([...parseAccelerator('CmdOrCtrl+Shift+t', true).mods].sort(), ['cmd', 'shift']);
    assert.deepEqual([...parseAccelerator('CmdOrCtrl+Shift+t', false).mods].sort(), ['ctrl', 'shift']);
    assert.equal(parseAccelerator('CmdOrCtrl+Shift+t', true).key, 'T');
  });

  test('one spelling per combination', () => {
    assert.equal(normalizeAccelerator('Shift+Command+T', true), normalizeAccelerator('CmdOrCtrl+Shift+T', true));
    assert.equal(normalizeAccelerator('Option+Super+x', true), normalizeAccelerator('Alt+Cmd+X', true));
    assert.notEqual(normalizeAccelerator('CmdOrCtrl+T', false), normalizeAccelerator('Super+T', false));
  });

  test('"Cmd++" is the plus key', () => {
    assert.equal(parseAccelerator('Cmd++', true).key, 'Plus');
  });

  test('what may be a command\'s keys', () => {
    assert.equal(checkBindable('Cmd+K', true), 'ok');
    assert.equal(checkBindable('Alt+K', false), 'ok');
    assert.equal(checkBindable('F6', true), 'ok');
    assert.equal(checkBindable('Shift+Escape', true), 'ok');
    assert.equal(checkBindable('K', true), 'modifier');
    assert.equal(checkBindable('Shift+K', true), 'modifier');
    assert.equal(checkBindable('Cmd+K', false), 'invalid', 'no Super key outside macOS');
    assert.equal(checkBindable('Cmd+F25', true), 'invalid');
  });

  test('the modifiers a list waits to see released', () => {
    assert.deepEqual(heldKeysOf('Ctrl+Shift+Tab', true), ['Control']);
    assert.deepEqual(heldKeysOf('CmdOrCtrl+P', true), ['Meta']);
    assert.deepEqual(heldKeysOf(undefined, true), []);
  });
});

describe('the user\'s bindings', () => {
  after(() => setKeyBindings({}));

  test('a binding replaces the default, null takes the keys away', () => {
    setKeyBindings({ 'view.history': 'F6', 'tab.new': null });
    assert.equal(commandAccelerator('view.history', true), 'F6');
    assert.equal(commandAccelerator('tab.new', true), undefined);
    assert.equal(commandAccelerator('tab.close', true), defaultAccelerator('tab.close', true));
  });
});
