/**
 * Search engines and their shortcuts, as Chrome's Manage search engines and site search: the
 * default engine takes typed text that is no address, and a shortcut typed first, then Space or
 * Tab (setting `searchKeywordTrigger`), searches with its engine instead. The list is the user's,
 * in settings.json (`searchEngines`, `defaultSearchEngine`), edited on browser://settings → Search
 * Engines (src/renderer/components/SearchEngines). Extensions add shortcuts of their own with
 * `omnibox.keyword` in their manifests (src/main/extensionOmnibox.ts): ExtensionKeyword, which the
 * user may change (`searchExtensionKeywords`).
 */

export interface SearchEngine {
  id: string;
  name: string;
  /** Typed before the query. Unique among the engines, compared without case. */
  keyword: string;
  /** The search page, `%s` where the query goes. */
  url: string;
}

/**
 * An extension's `omnibox.keyword`: typed before the query, the extension makes the suggestions.
 * The user may give it another shortcut, or none (`searchExtensionKeywords`): then its suggestions
 * come into every search typed in the omnibar (MIXED_MIN_RUN).
 */
export interface ExtensionKeyword {
  extensionId: string;
  name: string;
  /** The shortcut in use: the user's, or the manifest's; empty for none. */
  keyword: string;
  /** The manifest's `omnibox.keyword`. */
  defaultKeyword: string;
}

/**
 * Text needs a run of this many characters without a space before extensions without a shortcut
 * are asked for suggestions; and it must be no address.
 */
export const MIXED_MIN_RUN = 3;

/**
 * `tab` (the default): Tab after a shortcut, in the omnibar, searches with its engine; `space`: Space
 * too, also typed in the ⌘P box, so a first word that happens to be a shortcut turns into one.
 */
export type KeywordTrigger = 'space' | 'tab';

/** What the overlay and browser://settings get from main (`search:engines`). */
export interface SearchEnginesInfo {
  engines: SearchEngine[];
  defaultId: string;
  trigger: KeywordTrigger;
  extensions: ExtensionKeyword[];
}

/** Chrome's prepopulated engines, with short shortcuts of ours (Chrome's are the domains). */
export const BUILTIN_SEARCH_ENGINES: readonly SearchEngine[] = [
  { id: 'google', name: 'Google', keyword: 'go', url: 'https://www.google.com/search?q=%s' },
  { id: 'duckduckgo', name: 'DuckDuckGo', keyword: 'dd', url: 'https://duckduckgo.com/?q=%s' },
  { id: 'bing', name: 'Bing', keyword: 'bi', url: 'https://www.bing.com/search?q=%s' },
  { id: 'brave', name: 'Brave Search', keyword: 'br', url: 'https://search.brave.com/search?q=%s' },
  { id: 'ecosia', name: 'Ecosia', keyword: 'eco', url: 'https://www.ecosia.org/search?q=%s' },
  { id: 'startpage', name: 'Startpage', keyword: 'sta', url: 'https://www.startpage.com/do/dsearch?query=%s' },
];

/** Sites searched out of the box; browser://settings lists them under Site search. */
export const BUILTIN_SITE_SEARCH: readonly SearchEngine[] = [
  { id: 'wikipedia', name: 'Wikipedia', keyword: 'wi', url: 'https://en.wikipedia.org/w/index.php?title=Special:Search&search=%s' },
];

export const DEFAULT_SEARCH_ENGINE_ID = 'google';

/** The defaults of the search settings, for DEFAULT_SETTINGS in main.ts and Settings.tsx. */
export const SEARCH_DEFAULTS = {
  searchEngines: [...BUILTIN_SEARCH_ENGINES, ...BUILTIN_SITE_SEARCH].map((e) => ({ ...e })),
  defaultSearchEngine: DEFAULT_SEARCH_ENGINE_ID,
  searchKeywordTrigger: 'tab' as KeywordTrigger,
  /** Extension id → the shortcut the user gave it, `''` for none; absent: the manifest's. */
  searchExtensionKeywords: {} as Record<string, string>,
};

/** The engine that searches typed text: the default one, or the first when it is gone. */
export function defaultEngine(engines: readonly SearchEngine[], defaultId: string): SearchEngine {
  return engines.find((e) => e.id === defaultId) ?? engines[0] ?? BUILTIN_SEARCH_ENGINES[0];
}

/** The engine's search page for `query`: every `%s` takes it, encoded. */
export function searchUrl(template: string, query: string): string {
  return template.split('%s').join(encodeURIComponent(query));
}

/** Where a shortcut with nothing typed after it goes: the site of the search page. */
export function engineHome(template: string): string | null {
  try {
    const url = new URL(template.split('%s').join(''));
    return url.protocol === 'http:' || url.protocol === 'https:' ? `${url.origin}/` : null;
  } catch {
    return null;
  }
}

/** The site an engine searches, for its row: www.google.com. */
export function engineHost(template: string): string {
  try {
    return new URL(template.split('%s').join('')).host;
  } catch {
    return template;
  }
}

const sameKeyword = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The candidate whose shortcut `word` is, without case; the engines' before the extensions'. */
export function findKeyword<T extends { keyword: string }>(word: string, candidates: readonly T[]): T | undefined {
  return word ? candidates.find((c) => sameKeyword(c.keyword, word)) : undefined;
}

/**
 * A shortcut at the start of `text`, followed by a space: its engine or extension and the text
 * after it (the query, maybe empty). Null when the first word is no shortcut.
 */
export function keywordPrefix<T extends { keyword: string }>(text: string, candidates: readonly T[]): { match: T; query: string } | null {
  const m = /^(\S+)\s(.*)$/s.exec(text);
  if (!m) return null;
  const match = findKeyword(m[1], candidates);
  return match ? { match, query: m[2].trimStart() } : null;
}

export type EngineField = 'name' | 'keyword' | 'url';

/**
 * Why an engine cannot be saved as typed, field by field; empty when it can. `others` are the
 * other engines and the extensions' shortcuts, whose shortcuts it may not take.
 */
export function engineProblems(
  engine: Pick<SearchEngine, 'name' | 'keyword' | 'url'>,
  others: readonly { name: string; keyword: string }[],
): Partial<Record<EngineField, string>> {
  const problems: Partial<Record<EngineField, string>> = {};
  if (!engine.name.trim()) problems.name = 'Enter a name';

  const keyword = engine.keyword.trim();
  const taken = findKeyword(keyword, others);
  if (!keyword) problems.keyword = 'Enter a shortcut';
  else if (/\s/.test(keyword)) problems.keyword = 'A shortcut has no spaces';
  else if (taken) problems.keyword = `${taken.name} has this shortcut`;

  const url = engine.url.trim();
  if (!url) problems.url = 'Enter the URL of a search';
  else if (!url.includes('%s')) problems.url = 'Put %s where the query goes';
  else if (engineHome(url) === null) problems.url = 'Enter an http or https URL';
  return problems;
}

/**
 * Why `keyword` cannot be an extension's shortcut; null when it can. Empty is allowed: none. `others`
 * are the engines and the other extensions.
 */
export function extensionKeywordProblem(keyword: string, others: readonly { name: string; keyword: string }[]): string | null {
  const k = keyword.trim();
  if (!k) return null;
  if (/\s/.test(k)) return 'A shortcut has no spaces';
  const taken = findKeyword(k, others);
  return taken ? `${taken.name} has this shortcut` : null;
}

/** A setting's list as engines, invalid entries and repeated ids or shortcuts left out. */
export function sanitizeEngines(value: unknown): SearchEngine[] {
  if (!Array.isArray(value)) return [];
  const engines: SearchEngine[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const { id, name, keyword, url } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !id || typeof name !== 'string' || typeof keyword !== 'string' || typeof url !== 'string') continue;
    const engine = { id, name, keyword: keyword.trim(), url: url.trim() };
    const others = engines.map((e) => ({ name: e.name, keyword: e.keyword }));
    if (engines.some((e) => e.id === id) || Object.keys(engineProblems(engine, others)).length) continue;
    engines.push(engine);
  }
  return engines;
}

/** A fresh id for an engine the user adds. */
export function newEngineId(engines: readonly SearchEngine[]): string {
  let n = engines.length + 1;
  while (engines.some((e) => e.id === `custom-${n}`)) n++;
  return `custom-${n}`;
}
