/**
 * When macOS last opened a file (src/main/lastUsedDate.ts): the bytes of the attribute
 * `com.apple.lastuseddate#PS` as `xattr -px` prints them, for one path and for several.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { decodeLastUsed, LAST_USED_XATTR, lastUsedDates, parseLastUsedDates } from '../../src/main/lastUsedDate.ts';

// 2026-12-21 22:45:18.289 UTC: `mdls` showed the same file's kMDItemLastUsedDate as 22:45:18
const VALUE = 'FE AB 29 6B 00 00 00 00 27 00 40 11 00 00 00 00 ';
const TIME = Date.UTC(2026, 11, 21, 22, 45, 18, 289);

describe('decodeLastUsed', () => {
  test('seconds and nanoseconds, little-endian', () => {
    assert.equal(decodeLastUsed(VALUE), TIME);
    assert.equal(decodeLastUsed(VALUE.trim() + '\n'), TIME);
  });

  test('anything else is no date', () => {
    assert.equal(decodeLastUsed(''), undefined);
    assert.equal(decodeLastUsed('FE AB 29 6B'), undefined);
    assert.equal(decodeLastUsed('ZZ AB 29 6B 00 00 00 00 27 00 40 11 00 00 00 00'), undefined);
    assert.equal(decodeLastUsed('00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00'), undefined);
  });
});

describe('parseLastUsedDates', () => {
  test('one path: the value alone', () => {
    assert.deepEqual([...parseLastUsedDates(VALUE + '\n', ['/a.txt'])], [['/a.txt', TIME]]);
  });

  test('several: each path that has it, names with ": " too', () => {
    const out = `/d/a b: c.txt: \n${VALUE}\n/d/x.txt: \n${VALUE}\n`;
    const dates = parseLastUsedDates(out, ['/d/a b: c.txt', '/d/none.txt', '/d/x.txt']);
    assert.deepEqual([...dates.keys()], ['/d/a b: c.txt', '/d/x.txt']);
  });

  test('a path not asked for is not taken', () => {
    assert.equal(parseLastUsedDates(`/d/other: \n${VALUE}\n`, ['/d/a', '/d/b']).size, 0);
  });
});

describe('lastUsedDates', { skip: process.platform !== 'darwin' && 'macOS only' }, () => {
  test('reads the attribute with xattr, and nothing for a file without it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sygn-unit-xattr-'));
    try {
      const opened = path.join(dir, 'opened: yes.txt');
      const fresh = path.join(dir, 'fresh.txt');
      fs.writeFileSync(opened, 'a');
      fs.writeFileSync(fresh, 'b');
      execFileSync('/usr/bin/xattr', ['-wx', LAST_USED_XATTR, VALUE.replace(/ /g, ''), opened]);
      assert.deepEqual([...await lastUsedDates([opened, fresh])], [[opened, TIME]]);
      assert.deepEqual([...await lastUsedDates([opened])], [[opened, TIME]]);
      assert.equal((await lastUsedDates([fresh])).size, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
