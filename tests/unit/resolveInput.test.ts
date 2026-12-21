/**
 * What text typed in the omnibar (and the switcher's "Search …" row) opens: resolveTyped in
 * src/renderer/search/resolveInput.ts.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DEFAULT_SEARCH, fileUrlOfPath, resolveInput, resolveTyped } from '../../src/renderer/search/resolveInput.ts';
import type { SearchEnginesInfo } from '../../src/shared/searchEngines.ts';

const ENGINES: SearchEnginesInfo = {
  ...DEFAULT_SEARCH,
  engines: [
    { id: 'main', name: 'Main', keyword: 'mm', url: 'https://search.test/?q=%s' },
    { id: 'wiki', name: 'Wiki', keyword: 'wi', url: 'https://wiki.test/w?search=%s' },
  ],
  defaultId: 'main',
  trigger: 'space',
};
const HOME = '/Users/me';
const open = (text: string, search = ENGINES) => resolveInput(text, search, HOME);
const searchFor = (text: string) => `https://search.test/?q=${encodeURIComponent(text)}`;

describe('addresses', () => {
  for (const url of ['http://a.test/x', 'https://a.test', 'HTTPS://A.TEST/', 'file:///tmp/x.txt', 'browser://settings']) {
    test(`${url} opens as typed`, () => assert.equal(open(url), url));
  }

  test('localhost and IPv4 addresses open over http', () => {
    assert.equal(open('localhost'), 'http://localhost');
    assert.equal(open('localhost:3000/app'), 'http://localhost:3000/app');
    assert.equal(open('192.168.1.10:8080'), 'http://192.168.1.10:8080');
  });

  test('a host with a dot opens over https', () => {
    assert.equal(open('example.com'), 'https://example.com');
    assert.equal(open('sub.example.com/path?q=1'), 'https://sub.example.com/path?q=1');
  });
});

describe('local paths', () => {
  test('an absolute path is a file URL, escaped', () => {
    assert.equal(open('/tmp/a b.txt'), 'file:///tmp/a%20b.txt');
    assert.equal(fileUrlOfPath('/tmp/100% #1?.txt'), 'file:///tmp/100%25%20%231%3F.txt');
  });

  test('~ is the home folder, when it is known', () => {
    assert.equal(open('~'), 'file:///Users/me');
    assert.equal(open('~/Downloads/clip.mp4'), 'file:///Users/me/Downloads/clip.mp4');
    assert.equal(fileUrlOfPath('~/x', undefined), null);
  });

  test('a Windows home folder becomes /C:/…', () => {
    assert.equal(fileUrlOfPath('~/x.txt', 'C:\\Users\\me'), 'file:///C:/Users/me/x.txt');
  });

  test('//host is no local path', () => {
    assert.equal(fileUrlOfPath('//server/share'), null);
  });

  test('a path with spaces is a path, not a search', () => {
    assert.equal(open('/Users/me/My Documents/a.pdf'), 'file:///Users/me/My%20Documents/a.pdf');
  });
});

describe('searches', () => {
  test('text with a space searches with the default engine, encoded', () => {
    const r = resolveTyped('hello world & more', ENGINES, HOME);
    assert.equal(r.url, 'https://search.test/?q=hello%20world%20%26%20more');
    assert.equal(r.engine?.id, 'main');
    assert.equal(r.query, 'hello world & more');
  });

  test('one word without a dot searches', () => {
    assert.equal(open('sygn'), 'https://search.test/?q=sygn');
  });

  test('a shortcut and a space search with that engine (trigger: space)', () => {
    const r = resolveTyped('wi solid js', ENGINES, HOME);
    assert.equal(r.engine?.id, 'wiki');
    assert.equal(r.url, 'https://wiki.test/w?search=solid%20js');
  });

  test('shortcuts are matched without case', () => {
    assert.equal(resolveTyped('WI x', ENGINES, HOME).engine?.id, 'wiki');
  });

  test('a shortcut with nothing after it goes to the engine\'s site', () => {
    const r = resolveTyped('wi ', ENGINES, HOME);
    assert.equal(r.url, 'https://wiki.test/');
    assert.equal(r.engine?.id, 'wiki');
  });

  test('with shortcuts waiting for Tab, a shortcut typed with a space is plain text', () => {
    const r = resolveTyped('wi solid', { ...ENGINES, trigger: 'tab' }, HOME);
    assert.equal(r.engine?.id, 'main');
    assert.equal(r.query, 'wi solid');
  });

  test('a default engine that is gone falls back to the first one', () => {
    assert.equal(resolveTyped('x y', { ...ENGINES, defaultId: 'deleted' }, HOME).engine?.id, 'main');
  });
});

describe('schemes without //, as Chrome takes them', () => {
  test('about:blank opens', () => {
    assert.equal(open('about:blank'), 'about:blank');
    assert.equal(open('about:config'), searchFor('about:config'), 'other about: pages are not Electron\'s: a search');
  });

  test('a data: URL opens as typed, spaces and dots included', () => {
    for (const url of ['data:text/html,hi', 'data:text/html,a.b', 'data:text/html,<b>hello world</b>', 'data:,plain']) assert.equal(open(url), url);
  });

  test('text that only starts with data: searches', () => {
    assert.equal(open('data: what is it'), searchFor('data: what is it'));
    assert.equal(open('data:science'), searchFor('data:science'));
  });

  test('mailto:, tel: and sms: are taken as they are, for main to give to the system\'s app', () => {
    for (const url of ['mailto:a@b.test', 'MAILTO:a@b.test?subject=hi', 'tel:+15551234567', 'sms:+15551234567']) {
      assert.deepEqual(resolveTyped(url, ENGINES, HOME), { url });
    }
    assert.equal(open('mailto: a friend'), searchFor('mailto: a friend'), 'with a space: a search');
  });

  test('an IPv6 address in brackets opens over http', () => {
    assert.equal(open('[::1]'), 'http://[::1]');
    assert.equal(open('[::1]:8080'), 'http://[::1]:8080');
    assert.equal(open('[fe80::1]:3000/app?x=1'), 'http://[fe80::1]:3000/app?x=1');
    assert.equal(open('[not an address]'), searchFor('[not an address]'));
  });
});
