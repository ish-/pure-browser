/**
 * Search engines: the built-in list, checks of the Settings page, the saved list and suggestion
 * answers (src/shared/searchEngines.ts, docs/architecture/settings-and-search.md).
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  BUILTIN_SEARCH_ENGINES, BUILTIN_SITE_SEARCH, DEFAULT_SEARCH_ENGINE_ID, engineHome, engineHost, engineProblems,
  extensionKeywordProblem, imageSearchUrl, keywordPrefix, MAX_ENGINE_SUGGESTIONS, newEngineId, parseSuggestions, sanitizeEngines, searchUrl,
} from '../../src/shared/searchEngines.ts';

const builtin = [...BUILTIN_SEARCH_ENGINES, ...BUILTIN_SITE_SEARCH];

describe('built-in engines', () => {
  test('pass the Settings page\'s own checks, with unique ids and shortcuts', () => {
    builtin.forEach((engine, i) => {
      const others = builtin.filter((_, j) => j !== i);
      assert.deepEqual(engineProblems(engine, others), {}, engine.id);
    });
    assert.equal(new Set(builtin.map((e) => e.id)).size, builtin.length);
  });

  test('the default engine is one of them', () => {
    assert.ok(builtin.some((e) => e.id === DEFAULT_SEARCH_ENGINE_ID));
  });

  test('survive sanitizeEngines unchanged', () => {
    assert.deepEqual(sanitizeEngines(builtin.map((e) => ({ ...e }))), builtin);
  });
});

describe('URLs', () => {
  test('every %s takes the query, encoded', () => {
    assert.equal(searchUrl('https://s.test/?q=%s&again=%s', 'a b/c'), 'https://s.test/?q=a%20b%2Fc&again=a%20b%2Fc');
  });

  test('an engine\'s home is the origin of its search page, http(s) only', () => {
    assert.equal(engineHome('https://www.google.com/search?q=%s'), 'https://www.google.com/');
    assert.equal(engineHome('javascript:%s'), null);
    assert.equal(engineHome('not a url %s'), null);
    assert.equal(engineHost('https://www.google.com/search?q=%s'), 'www.google.com');
  });

  test('search by image: Google\'s, Bing\'s and Yandex\'s engines, an http(s) image only', () => {
    const image = 'https://img.test/a b.png?x=1&y=2';
    const sent = encodeURIComponent(image);
    const url = (id: string) => builtin.find((e) => e.id === id)!.url;
    assert.equal(imageSearchUrl(url('google'), image), `https://lens.google.com/uploadbyurl?url=${sent}`);
    assert.equal(imageSearchUrl('https://www.google.de/search?q=%s', image), `https://lens.google.com/uploadbyurl?url=${sent}`);
    assert.equal(imageSearchUrl(url('bing'), image), `https://www.bing.com/images/search?view=detailv2&iss=sbi&form=SBIVSP&sbisrc=UrlPaste&q=imgurl:${sent}`);
    assert.equal(imageSearchUrl('https://yandex.ru/search/?text=%s', image), `https://yandex.ru/images/search?rpt=imageview&url=${sent}`);
    for (const id of ['duckduckgo', 'brave', 'ecosia', 'startpage', 'wikipedia']) assert.equal(imageSearchUrl(url(id), image), null, id);
    // Not a host that merely contains the name
    assert.equal(imageSearchUrl('https://notgoogle.example/?q=%s', image), null);
    assert.equal(imageSearchUrl(url('google'), 'data:image/png;base64,AAAA'), null);
    assert.equal(imageSearchUrl(url('google'), 'blob:https://a.test/1'), null);
  });
});

describe('shortcuts', () => {
  const engines = [{ keyword: 'wi', name: 'Wiki' }, { keyword: 'go', name: 'Go' }];

  test('a shortcut counts only followed by a space', () => {
    assert.deepEqual(keywordPrefix('wi solid', engines), { match: engines[0], query: 'solid' });
    assert.equal(keywordPrefix('wiki', engines), null);
    assert.equal(keywordPrefix('wi', engines), null);
    assert.deepEqual(keywordPrefix('wi   x', engines)?.query, 'x');
  });

  test('the Settings page refuses an empty, spaced or taken shortcut, and a URL without %s', () => {
    const problems = engineProblems({ name: '', keyword: 'Go', url: 'https://x.test/' }, engines);
    assert.deepEqual(Object.keys(problems).sort(), ['keyword', 'name', 'url']);
    assert.match(problems.keyword!, /Go has this shortcut/);
    assert.match(problems.url!, /%s/);
    assert.match(engineProblems({ name: 'n', keyword: 'a b', url: 'https://x.test/?q=%s' }, []).keyword!, /no spaces/);
    assert.match(engineProblems({ name: 'n', keyword: 'k', url: 'ftp://x.test/%s' }, []).url!, /http/);
    assert.match(engineProblems({ name: 'n', keyword: 'k', url: 'https://x.test/?q=%s', suggestUrl: 'https://x.test/' }, []).suggestUrl!, /%s/);
  });

  test('an extension\'s shortcut may be empty, not spaced or taken', () => {
    assert.equal(extensionKeywordProblem('', engines), null);
    assert.match(extensionKeywordProblem('WI', engines)!, /Wiki has this shortcut/);
    assert.match(extensionKeywordProblem('a b', engines)!, /no spaces/);
  });
});

describe('the saved list', () => {
  test('drops entries that are not engines, repeated ids and taken shortcuts', () => {
    const kept = sanitizeEngines([
      { id: 'a', name: 'A', keyword: 'aa', url: 'https://a.test/?q=%s' },
      { id: 'a', name: 'A again', keyword: 'ab', url: 'https://a.test/?q=%s' },
      { id: 'b', name: 'B', keyword: 'AA', url: 'https://b.test/?q=%s' },
      { id: 'c', name: 'C', keyword: 'cc', url: 'https://c.test/' },
      null, 'x', { id: 'd' },
      { id: 'e', name: 'E', keyword: ' ee ', url: ' https://e.test/?q=%s ', suggestUrl: 'nonsense' },
    ]);
    assert.deepEqual(kept, [
      { id: 'a', name: 'A', keyword: 'aa', url: 'https://a.test/?q=%s' },
      { id: 'e', name: 'E', keyword: 'ee', url: 'https://e.test/?q=%s', suggestUrl: '' },
    ]);
    assert.deepEqual(sanitizeEngines('not a list'), []);
  });

  test('a built-in engine saved without a suggestion URL gets its own; one emptied stays empty', () => {
    const google = BUILTIN_SEARCH_ENGINES.find((e) => e.id === 'google')!;
    const { suggestUrl, ...old } = google;
    assert.equal(sanitizeEngines([old])[0].suggestUrl, suggestUrl);
    assert.equal(sanitizeEngines([{ ...old, suggestUrl: '' }])[0].suggestUrl, '');
  });

  test('a new engine gets an id no other has', () => {
    assert.equal(newEngineId([{ id: 'custom-2', name: '', keyword: '', url: '' }]), 'custom-3');
  });
});

describe('suggestions', () => {
  test('OpenSearch JSON: the suggestions in order, repeats and empty ones left out', () => {
    assert.deepEqual(parseSuggestions(['q', ['one', 'two', 'One', ' ', 'three']]).map((s) => s.text), ['one', 'two', 'three']);
  });

  test('Google\'s relevance orders them, sites become URLs, other kinds are left out', () => {
    const parsed = parseSuggestions(['q', ['low', 'https://site.test/', 'calc', 'high'], ['', 'Site title', '', ''], [], {
      'google:suggestrelevance': [500, 900, 1000, 800],
      'google:suggesttype': ['QUERY', 'NAVIGATION', 'CALCULATOR', 'QUERY'],
    }]);
    assert.deepEqual(parsed, [
      { text: 'https://site.test/', relevance: 900, url: 'https://site.test/', title: 'Site title' },
      { text: 'high', relevance: 800 },
      { text: 'low', relevance: 500 },
    ]);
  });

  test('a navigation that is no http(s) site is left out; at most MAX_ENGINE_SUGGESTIONS', () => {
    assert.deepEqual(parseSuggestions(['q', ['javascript:alert(1)'], [], [], { 'google:suggesttype': ['NAVIGATION'] }]), []);
    const many = Array.from({ length: 20 }, (_, i) => `s${i}`);
    assert.equal(parseSuggestions(['q', many]).length, MAX_ENGINE_SUGGESTIONS);
  });

  test('anything else is no answer', () => {
    for (const bad of [null, {}, 'x', ['q'], ['q', 'not a list']]) assert.deepEqual(parseSuggestions(bad), []);
  });
});
