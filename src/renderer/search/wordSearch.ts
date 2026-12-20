/**
 * Search by words, for the lists that filter as you type (tabs, history, commands,
 * headings). The query is split at spaces, and every part must be found in some field
 * of the item, in one of three ways, best first:
 *
 * 1. at the start of a word: "cop" finds "Copy", "tube" finds "YouTube", "new tab" finds
 *    "Tabs: New Tab";
 * 2. in pieces over the starts of consecutive words: "devt" finds "Developer Tools", "fs"
 *    "Full Screen", "yt" "YouTube". The words must follow each other, so that "fs" does
 *    not take any f-word followed somewhere by an s-word;
 * 3. whole, inside a word, from INSIDE_MIN characters on: "schutz" finds "Datenschutz",
 *    "hub" finds "github.com".
 *
 * Letters scattered over the text never match. Fuse's fuzzy search did that ("oa" gave
 * "P[a]ge: C[o]py [a]s"), and the lists filled with noise.
 *
 * A word starts after anything but a letter or digit, at a lower→upper case change
 * (YouTube), at the last capital of a run followed by lower case (PDFViewer) and between
 * letters and digits (h264). A part that starts with punctuation (".com", "/wiki")
 * matches anywhere. Case is ignored.
 *
 * Ranking: at a word start a part counts 1, 2 when it is a whole word, plus 0.5 at the
 * start of the field (for a URL, the start of its host), plus 1 in the host of a site's
 * root page, so that "music" puts music.youtube.com/ above its pages; over word starts
 * 0.8; inside a word 0.5. Each part takes its best field, and the whole query found as
 * one phrase at a word start adds 1. Equal scores keep the order of the items (recency
 * for history, table order for commands).
 */

import { pageAddress } from './pageAddress';

/** Matched ranges in a text, `[start, end]` with `end` included, sorted and disjoint. */
export type Ranges = ReadonlyArray<[number, number]>;

export interface WordField<T> {
  text: (item: T) => string | undefined;
  /** A URL: its scheme and `www.` are not searched (no "http" matching every URL), and its host is the field's start. */
  url?: boolean;
}

/** A page's title, then its address as shown (pageAddress): `ranges[0]` and `ranges[1]` of a match. */
export const PAGE_FIELDS: ReadonlyArray<WordField<{ title?: string; url: string }>> = [
  { text: (page) => page.title },
  { text: (page) => pageAddress(page.url), url: true },
];

export interface WordMatch<T> {
  item: T;
  score: number;
  /** Matched ranges of each field, in the order of the fields. */
  ranges: Ranges[];
}

export interface WordIndex<T> {
  /** Items with every part of `query` in them, best first. An empty query returns all items. */
  search(query: string, limit?: number): WordMatch<T>[];
}

/** A part shorter than this is never looked for inside words: "oa" would be in half the list. */
const INSIDE_MIN = 3;
const ROOT_BONUS = 1;
const SPREAD_SCORE = 0.8;
const INSIDE_SCORE = 0.5;

// Character kinds. ASCII is classified by code, the rest by Unicode property.
const NONE = 0;
const LOWER = 1;
const UPPER = 2;
const DIGIT = 3;
const OTHER = 4; // a letter without case, or a combining mark

const RE_LOWER = /\p{Ll}/u;
const RE_UPPER = /\p{Lu}/u;
const RE_DIGIT = /\p{N}/u;
const RE_WORD = /[\p{L}\p{N}\p{M}]/u;

function kinds(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 128) {
      out[i] = c >= 97 && c <= 122 ? LOWER : c >= 65 && c <= 90 ? UPPER : c >= 48 && c <= 57 ? DIGIT : NONE;
    } else {
      const ch = s[i];
      out[i] = RE_LOWER.test(ch) ? LOWER : RE_UPPER.test(ch) ? UPPER : RE_DIGIT.test(ch) ? DIGIT : RE_WORD.test(ch) ? OTHER : NONE;
    }
  }
  return out;
}

/** `[i]` is 1 where a word starts or the one before it ends, for `i` from 0 to the length. */
function bounds(k: Uint8Array): Uint8Array {
  const n = k.length;
  const b = new Uint8Array(n + 1);
  b[0] = b[n] = 1;
  for (let i = 1; i < n; i++) {
    const prev = k[i - 1];
    const cur = k[i];
    const at =
      prev === NONE ||
      cur === NONE ||
      (prev === LOWER && cur === UPPER) ||
      (prev === UPPER && cur === UPPER && k[i + 1] === LOWER) ||
      (prev === DIGIT) !== (cur === DIGIT);
    b[i] = at ? 1 : 0;
  }
  return b;
}

/** Lower case with the same length as `s`, so that indices in it are indices in `s`. */
function fold(s: string): string {
  const lower = s.toLowerCase();
  if (lower.length === s.length) return lower;
  // A few letters grow when lowered (İ → i̇): those stay as they are.
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i].toLowerCase();
    out += c.length === 1 ? c : s[i];
  }
  return out;
}

interface Prepared {
  folded: string;
  /**
   * Where the field's own text starts: after a URL's scheme and `www.`, 0 for others. A match
   * must end after it, and one that starts at or before it is at the start of the field.
   */
  start: number;
  /** A site's root page (nothing after the host but `/`): where its host ends. 0 for anything else. */
  rootEnd: number;
  bounds: Uint8Array;
  /** Start and end (excluded) of every word from `start` on: `[start0, end0, start1, end1, …]`. */
  words: number[];
}

function prepare(text: string, url: boolean): Prepared {
  const start = url ? (/^[a-z][a-z0-9+.-]*:(?:\/\/)?(?:www\.)?/i.exec(text)?.[0].length ?? 0) : 0;
  const hostEnd = url ? text.slice(start).search(/[/?#]|$/) + start : 0;
  const rootEnd = url && hostEnd > start && /^\/?$/.test(text.slice(hostEnd)) ? hostEnd : 0;
  const k = kinds(text);
  const b = bounds(k);
  const words: number[] = [];
  for (let i = start; i < text.length; i++) {
    if (k[i] === NONE || !b[i]) continue;
    let end = i + 1;
    while (!b[end]) end++;
    words.push(i, end);
    i = end - 1;
  }
  return { folded: fold(text), start, rootEnd, bounds: b, words };
}

/** Way 1: the best score of `term` at a word start (0: none), pushing every place it is. */
function atWordStart(field: Prepared, term: string, ranges: Array<[number, number]>): number {
  let best = 0;
  for (let i = field.folded.indexOf(term); i !== -1; i = field.folded.indexOf(term, i + 1)) {
    const end = i + term.length;
    if (end <= field.start || !field.bounds[i]) continue;
    ranges.push([i, end - 1]);
    best = Math.max(best, 1 + field.bounds[end] + (i <= field.start ? 0.5 : 0) + (end <= field.rootEnd ? ROOT_BONUS : 0));
  }
  return best;
}

/** Way 2: whether `term` splits into prefixes of consecutive words, pushing the first such split. */
function overWordStarts(field: Prepared, term: string, ranges: Array<[number, number]>): boolean {
  const { folded, words } = field;
  const pieces: Array<[number, number]> = [];
  const failed = new Set<number>();
  const from = (w: number, k: number): boolean => {
    if (k === term.length) return true;
    if (w >= words.length || failed.has(w * term.length + k)) return false;
    const start = words[w];
    const end = words[w + 1];
    let n = 0;
    while (k + n < term.length && start + n < end && folded[start + n] === term[k + n]) n++;
    for (let len = n; len > 0; len--) {
      pieces.push([start, start + len - 1]);
      if (from(w + 2, k + len)) return true;
      pieces.pop();
    }
    failed.add(w * term.length + k);
    return false;
  };
  for (let w = 0; w < words.length; w += 2) {
    if (from(w, 0)) {
      ranges.push(...pieces);
      return true;
    }
  }
  return false;
}

/** Way 3: whether `term` is anywhere in the field, pushing every place it is. */
function insideWord(field: Prepared, term: string, ranges: Array<[number, number]>): boolean {
  let found = false;
  for (let i = field.folded.indexOf(term); i !== -1; i = field.folded.indexOf(term, i + 1)) {
    if (i + term.length <= field.start) continue;
    ranges.push([i, i + term.length - 1]);
    found = true;
  }
  return found;
}

/** The score of `term` in `field` by the best way it is found there (0: not found). */
function matchTerm(field: Prepared, term: string, ranges: Array<[number, number]>): number {
  return (
    atWordStart(field, term, ranges) ||
    (overWordStarts(field, term, ranges) ? SPREAD_SCORE : 0) ||
    (term.length >= INSIDE_MIN && insideWord(field, term, ranges) ? INSIDE_SCORE : 0)
  );
}

function merge(ranges: Array<[number, number]>): Ranges {
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: Array<[number, number]> = [];
  for (const [start, end] of ranges) {
    const last = out[out.length - 1];
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

/** Prepares `items` once; search them as often as the query changes. */
export function wordIndex<T>(items: readonly T[], fields: ReadonlyArray<WordField<T>>): WordIndex<T> {
  const prepared = items.map((item) => fields.map((f) => prepare(f.text(item) ?? '', !!f.url)));

  return {
    search(query, limit = Infinity) {
      const terms = [...new Set(fold(query).split(/\s+/).filter(Boolean))];
      if (!terms.length) return items.slice(0, limit).map((item) => ({ item, score: 0, ranges: fields.map(() => []) }));
      const phrase = terms.length > 1 ? terms.join(' ') : '';

      const found: Array<WordMatch<T> & { order: number }> = [];
      items.forEach((item, order) => {
        const own = prepared[order];
        const ranges = own.map((): Array<[number, number]> => []);
        let score = 0;
        for (const term of terms) {
          let best = 0;
          own.forEach((field, f) => {
            best = Math.max(best, matchTerm(field, term, ranges[f]));
          });
          if (!best) return;
          score += best;
        }
        if (phrase) {
          // Every field, not just the first that has it: the phrase is highlighted as one.
          let has = false;
          own.forEach((field, f) => {
            if (atWordStart(field, phrase, ranges[f])) has = true;
          });
          if (has) score += 1;
        }
        found.push({ item, score, ranges: ranges.map(merge), order });
      });

      found.sort((a, b) => b.score - a.score || a.order - b.order);
      return found.slice(0, limit).map(({ item, score, ranges }) => ({ item, score, ranges }));
    },
  };
}

/** Just the items of `wordIndex(items, fields).search(query)`. */
export function searchWords<T>(items: readonly T[], query: string, fields: ReadonlyArray<WordField<T>>): T[] {
  return wordIndex(items, fields).search(query).map((m) => m.item);
}
