/**
 * How addresses are shown (src/shared/address.ts): local files as paths with ~, and what is kept
 * as the URL so that nothing can hide what it says.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { addressText, fileKind, isOutsideAddress, titleIsFileName, withScheme } from '../../src/shared/address.ts';
import { fileUrlOfPath } from '../../src/renderer/search/resolveInput.ts';

const HOME = '/Users/me';

describe('addressText', () => {
  test('web addresses stay as they are', () => {
    assert.equal(addressText('https://a.test/x?y#z', HOME), 'https://a.test/x?y#z');
  });

  test('a local file is its path, the home folder ~', () => {
    assert.equal(addressText('file:///Users/me/Downloads/a%20b.mp4', HOME), '~/Downloads/a b.mp4');
    assert.equal(addressText('file:///Users/me', HOME), '~');
    assert.equal(addressText('file:///tmp/x.txt', HOME), '/tmp/x.txt');
    assert.equal(addressText('file:///Users/meadow/x', HOME), '/Users/meadow/x', 'only the home folder itself');
  });

  test('the omnibar takes the shown path back to the same file', () => {
    for (const url of ['file:///Users/me/Downloads/a%20b.mp4', 'file:///tmp/100%25%20%231.txt']) {
      assert.equal(fileUrlOfPath(addressText(url, HOME), HOME), url);
    }
  });

  test('kept as the URL: a host, and characters that could hide or reorder the path', () => {
    assert.equal(addressText('file://server/share/x', HOME), 'file://server/share/x');
    for (const url of ['file:///tmp/a%E2%80%AEtxt.exe', 'file:///tmp/a%00b', 'file:///tmp/a%E2%80%8Bb']) {
      assert.equal(addressText(url, HOME), url);
    }
  });

  test('a Windows path in the home folder', () => {
    assert.equal(addressText('file:///C:/Users/me/x.txt', 'C:\\Users\\me'), '~/x.txt');
  });
});

describe('fileKind', () => {
  test('by the last extension, for local files only', () => {
    assert.equal(fileKind('file:///x/16_9.mov.mp4'), 'video');
    assert.equal(fileKind('file:///x/song.FLAC'), 'audio');
    assert.equal(fileKind('file:///x/main.ts'), 'text');
    assert.equal(fileKind('file:///x/archive.zip'), 'file');
    assert.equal(fileKind('file:///x/.bashrc'), 'file');
    assert.equal(fileKind('https://a.test/x.png'), null);
  });
});

describe('titleIsFileName', () => {
  test('the address, the file name or an image\'s name with its size say nothing more', () => {
    assert.equal(titleIsFileName('file:///x/my%20file%20%231.txt', 'my file %231.txt'), true);
    assert.equal(titleIsFileName('file:///x/i.png', 'i.png (320×240)'), true);
    assert.equal(titleIsFileName('file:///x/i.png', ''), true);
    assert.equal(titleIsFileName('file:///x/page.html', 'A Real Title'), false);
    assert.equal(titleIsFileName('https://a.test/i.png', 'i.png'), false);
  });
});

describe('withScheme', () => {
  test('a URL with a scheme loads as it is', () => {
    for (const url of ['https://a.test/x', 'http://a.test', 'file:///tmp/x', 'chrome-extension://abc/popup.html', 'about:blank', 'data:text/html,a.b', 'DATA:,x']) {
      assert.equal(withScheme(url), url);
    }
  });

  test('a bare host gets https://', () => {
    assert.equal(withScheme('example.com/a'), 'https://example.com/a');
    assert.equal(withScheme('aboutus.test'), 'https://aboutus.test');
  });
});

describe('isOutsideAddress', () => {
  test('mail, phone and messages are the system\'s, nothing else', () => {
    assert.deepEqual(
      ['mailto:a@b.test', 'TEL:123', 'sms:123', 'https://a.test', 'mailto', 'about:blank', 'data:,x'].map(isOutsideAddress),
      [true, true, true, false, false, false, false],
    );
  });
});
