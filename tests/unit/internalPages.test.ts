/**
 * The browser:// pages the omnibar suggests for typed text: internalPagesFor in
 * src/renderer/search/internalPages.ts.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { INTERNAL_PAGES, internalPagesFor } from '../../src/renderer/search/internalPages.ts';

const names = (text: string) => internalPagesFor(text).map((p) => p.name);
const ALL = INTERNAL_PAGES.map((p) => p.name);

describe('typed as an address', () => {
  test('browser:// alone lists every page, none to open on Enter', () => {
    const found = internalPagesFor('browser://');
    assert.deepEqual(found.map((p) => p.name), ALL);
    assert.ok(found.every((p) => !p.address));
  });

  test('the start of a name completes it, to open on Enter', () => {
    assert.deepEqual(internalPagesFor('browser://se'), [
      { name: 'settings', title: 'Settings', url: 'browser://settings', address: true, matched: 2 },
    ]);
    assert.deepEqual(names('BROWSER://D'), ['downloads']);
    assert.deepEqual(names('browser://settings'), ['settings']);
  });

  test('with one slash or none after the colon', () => {
    assert.deepEqual(names('browser:ext'), ['extensions']);
    assert.deepEqual(names('browser:/ho'), ['home']);
    assert.deepEqual(names('browser:'), ALL);
  });

  test('anything past a name is no page', () => {
    assert.deepEqual(names('browser://settingsx'), []);
    assert.deepEqual(names('browser://site-settings?site=https://a.test'), []);
  });
});

describe('typed as a word', () => {
  test('the start of a name, from three letters on', () => {
    assert.deepEqual(names('sett'), ['settings']);
    assert.deepEqual(names('Down'), ['downloads']);
    assert.deepEqual(names('hom'), ['home']);
    assert.deepEqual(names('se'), []);
    assert.deepEqual(names('h'), []);
  });

  test('the start of browser:// lists every page, none to open on Enter', () => {
    const found = internalPagesFor('brows');
    assert.deepEqual(found.map((p) => p.name), ALL);
    assert.ok(found.every((p) => !p.address && p.matched === 0));
    assert.deepEqual(names('br'), []);
  });

  test('not inside a name, nor in text with a space', () => {
    assert.deepEqual(names('tings'), []);
    assert.deepEqual(names('home depot'), []);
    assert.deepEqual(names('settings '), ['settings']);
  });
});
