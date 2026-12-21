import { pageAddress } from './pageAddress';

/**
 * One order for the omnibar's rows, whatever they come from: history, the Search row (what you
 * typed), the rows of extensions without a shortcut, and the search engine's suggestions. Every
 * row gets a relevance on Chrome's scale, as Chrome's providers do, so that Google's own
 * relevances (`google:suggestrelevance`, parseSuggestions) mean what they mean in Chrome: what you
 * typed as a search is 1300 there, its server suggestions mostly 550–1250.
 *
 * The first row is what Enter takes. As in Chrome, only a row whose effect shows in the input can
 * be it: the Search row, or the best page of history whose address starts with what is typed
 * ("gith" → github.com; Chrome then completes it in the input), only one, as Chrome completes
 * one; other such pages count as any page of history. A suggestion never is: Enter would search
 * for text that is not in the input. So rows that come later (suggestions, extensions) can only
 * move rows below the first; they re-sort them on every answer, and Omnibar.tsx keeps the
 * selection on its row.
 *
 * The numbers are ours, tuned by hand against Chrome's (not read from its source).
 */

/** What you typed, as a search or an address. */
export const TYPED_RELEVANCE = 1300;
/** At most this many rows. */
export const MAX_ROWS = 10;

export interface Ranked<T> {
  row: T;
  /** One row per key: of two, the higher relevance stays. */
  key: string;
  relevance: number;
  /** May be the first row, what Enter takes. */
  canDefault?: boolean;
}

/** An address without its scheme and `www.`, lower case: what typed text is compared with. */
const bare = (text: string) => text.toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^www\./, '');

const isSiteRoot = (url: string) => {
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.pathname === '/' && !u.search && !u.hash;
  } catch {
    return false;
  }
};

const DAY = 86_400_000;

/**
 * A page of history: `score` is its word search score (wordSearch.ts) over `terms` parts of the
 * query. `relevance` places it below the Search row, by how well it matches, how often and how
 * lately it was visited. `inline` is set when its address starts with the typed text and it was
 * visited twice or is a site's root: the relevance it would have as the first row, above the
 * Search row (preferHistory picks one).
 */
export function historyRelevance(
  page: { url: string; visitCount: number; visitTime: number },
  score: number,
  terms: number,
  query: string,
  now: number,
): { relevance: number; inline?: number } {
  const visits = Math.max(1, page.visitCount);
  const days = (now - page.visitTime) / DAY;
  const recency = days <= 3 ? 1 : days <= 14 ? 0.7 : days <= 90 ? 0.5 : 0.3;
  const frecency = Math.min(5, Math.log2(1 + visits)) * recency;
  const match = Math.min(3, score / Math.max(1, terms));
  const relevance = Math.round(500 + 120 * match + 60 * frecency);

  const typed = bare(query.trim());
  const root = isSiteRoot(page.url);
  if (typed && !/\s/.test(typed) && bare(pageAddress(page.url)).startsWith(typed) && (visits >= 2 || root)) {
    return { relevance, inline: Math.round(1350 + Math.min(60, 15 * Math.log2(1 + visits)) + (root ? 30 : 0)) };
  }
  return { relevance };
}

/** Of the pages whose address starts with the typed text, the best becomes a candidate for the first row. */
export function preferHistory<T>(pages: Array<Ranked<T> & { inline?: number }>): void {
  let best: (Ranked<T> & { inline?: number }) | undefined;
  for (const page of pages) if (page.inline !== undefined && (!best || page.inline > best.inline!)) best = page;
  if (!best) return;
  best.relevance = best.inline!;
  best.canDefault = true;
}

/** An engine's suggestion: its own relevance (Google's), else by its place in the engine's list. */
export const engineRelevance = (relevance: number | undefined, index: number) => relevance ?? 800 - 25 * index;

/** A row of an extension without a shortcut, by its place in the extension's list. */
export const extensionRelevance = (index: number) => 850 - 30 * index;

/**
 * A browser:// page (internalPages.ts): typed as its address (`browser://se`), above the Search
 * row and the one that may be first, as Chrome completes `chrome://se`; by its name ("sett"),
 * right below the Search row.
 */
export const internalRelevance = (address: boolean) => (address ? 1400 : 1250);

/**
 * The rows in order: the best that may be first, then the rest by relevance (equal ones as they
 * came), MAX_ROWS at most.
 */
export function rank<T>(candidates: readonly Ranked<T>[], max = MAX_ROWS): T[] {
  const best = new Map<string, Ranked<T>>();
  for (const c of candidates) {
    const had = best.get(c.key);
    if (!had || c.relevance > had.relevance) best.set(c.key, had ? { ...c, canDefault: c.canDefault || had.canDefault } : c);
  }
  const sorted = [...best.values()].sort((a, b) => b.relevance - a.relevance);
  const first = sorted.find((c) => c.canDefault);
  const rest = sorted.filter((c) => c !== first);
  return (first ? [first, ...rest] : rest).slice(0, max).map((c) => c.row);
}
