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
  /**
   * Where the omnibar asks for suggestions as you type (setting `searchSuggestions`), `%s` where the
   * text goes; the answer is OpenSearch JSON, `[text, [suggestion, …], …]`. Empty or absent: none.
   */
  suggestUrl?: string;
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
  /** Setting `searchSuggestions`: the engine's suggestions as you type. */
  suggest: boolean;
}

/**
 * Chrome's prepopulated engines, with short shortcuts of ours (Chrome's are the domains). Their
 * suggestion URLs are the ones browsers use, documented by none but Bing's (all answered OpenSearch
 * JSON in UTF-8 on 2026-12-20); they may change. Google's adds Chrome's extras (parseSuggestions).
 */
export const BUILTIN_SEARCH_ENGINES: readonly SearchEngine[] = [
  {
    id: 'google', name: 'Google', keyword: 'go', url: 'https://www.google.com/search?q=%s',
    // client=chrome: with Google's relevance of each suggestion, and sites (NAVIGATION) among them
    suggestUrl: 'https://suggestqueries.google.com/complete/search?client=chrome&q=%s',
  },
  {
    id: 'duckduckgo', name: 'DuckDuckGo', keyword: 'dd', url: 'https://duckduckgo.com/?q=%s',
    suggestUrl: 'https://duckduckgo.com/ac/?type=list&q=%s',
  },
  {
    id: 'bing', name: 'Bing', keyword: 'bi', url: 'https://www.bing.com/search?q=%s',
    suggestUrl: 'https://api.bing.com/osjson.aspx?query=%s',
  },
  {
    id: 'brave', name: 'Brave Search', keyword: 'br', url: 'https://search.brave.com/search?q=%s',
    suggestUrl: 'https://search.brave.com/api/suggest?q=%s',
  },
  {
    id: 'ecosia', name: 'Ecosia', keyword: 'eco', url: 'https://www.ecosia.org/search?q=%s',
    suggestUrl: 'https://ac.ecosia.org/autocomplete?type=list&q=%s',
  },
  {
    id: 'startpage', name: 'Startpage', keyword: 'sta', url: 'https://www.startpage.com/do/dsearch?query=%s',
    suggestUrl: 'https://www.startpage.com/osuggestions?q=%s',
  },
];

/** Sites searched out of the box; browser://settings lists them under Site search. */
export const BUILTIN_SITE_SEARCH: readonly SearchEngine[] = [
  {
    id: 'wikipedia', name: 'Wikipedia', keyword: 'wi', url: 'https://en.wikipedia.org/w/index.php?title=Special:Search&search=%s',
    suggestUrl: 'https://en.wikipedia.org/w/api.php?action=opensearch&format=json&namespace=0&limit=10&search=%s',
  },
];

export const DEFAULT_SEARCH_ENGINE_ID = 'google';

/** The defaults of the search settings, for DEFAULT_SETTINGS in main.ts and Settings.tsx. */
export const SEARCH_DEFAULTS = {
  searchEngines: [...BUILTIN_SEARCH_ENGINES, ...BUILTIN_SITE_SEARCH].map((e) => ({ ...e })),
  defaultSearchEngine: DEFAULT_SEARCH_ENGINE_ID,
  searchKeywordTrigger: 'tab' as KeywordTrigger,
  /** Extension id → the shortcut the user gave it, `''` for none; absent: the manifest's. */
  searchExtensionKeywords: {} as Record<string, string>,
  /** Ask the engine for suggestions as you type (its `suggestUrl`), as Chrome does. */
  searchSuggestions: true,
};

/** The engine that searches typed text: the default one, or the first when it is gone. */
export function defaultEngine(engines: readonly SearchEngine[], defaultId: string): SearchEngine {
  return engines.find((e) => e.id === defaultId) ?? engines[0] ?? BUILTIN_SEARCH_ENGINES[0];
}

/** The engine's search page for `query`: every `%s` takes it, encoded. */
export function searchUrl(template: string, query: string): string {
  return template.split('%s').join(encodeURIComponent(query));
}

/**
 * Search by an image's address, as Chrome's "Search Google for Image", by the site of the engine's
 * search page (an engine has no field for it): Google's goes to Lens, Bing's and Yandex's to their
 * own (each answered with a search for a test image on 2026-12-22; none is documented, they may
 * change). Null for the others (DuckDuckGo, Brave, Ecosia and Startpage have none) and for an image
 * without an http(s) address, as only its address is sent.
 */
export function imageSearchUrl(engineTemplate: string, imageUrl: string): string | null {
  if (!/^https?:/i.test(imageUrl)) return null;
  let host: string;
  try {
    host = new URL(engineTemplate.split('%s').join('')).hostname.toLowerCase();
  } catch {
    return null;
  }
  const image = encodeURIComponent(imageUrl);
  if (/(^|\.)google\.[a-z.]+$/.test(host)) return `https://lens.google.com/uploadbyurl?url=${image}`;
  if (/(^|\.)bing\.com$/.test(host)) return `https://www.bing.com/images/search?view=detailv2&iss=sbi&form=SBIVSP&sbisrc=UrlPaste&q=imgurl:${image}`;
  if (/(^|\.)(yandex\.[a-z.]+|ya\.ru)$/.test(host)) return `https://${host}/images/search?rpt=imageview&url=${image}`;
  return null;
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

export type EngineField = 'name' | 'keyword' | 'url' | 'suggestUrl';

/** Why a URL with `%s` cannot be used; null when it can. */
function templateProblem(url: string): string | null {
  if (!url.includes('%s')) return 'Put %s where the query goes';
  if (engineHome(url) === null) return 'Enter an http or https URL';
  return null;
}

/**
 * Why an engine cannot be saved as typed, field by field; empty when it can. `others` are the
 * other engines and the extensions' shortcuts, whose shortcuts it may not take.
 */
export function engineProblems(
  engine: Pick<SearchEngine, 'name' | 'keyword' | 'url' | 'suggestUrl'>,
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
  const urlProblem = url ? templateProblem(url) : 'Enter the URL of a search';
  if (urlProblem) problems.url = urlProblem;

  const suggestUrl = engine.suggestUrl?.trim();
  const suggestProblem = suggestUrl ? templateProblem(suggestUrl) : null;
  if (suggestProblem) problems.suggestUrl = suggestProblem;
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

/**
 * A setting's list as engines, invalid entries and repeated ids or shortcuts left out. A suggestion
 * URL that cannot be used is dropped; a built-in engine saved without one (from before they had
 * them) gets its own, while one the user emptied stays empty.
 */
export function sanitizeEngines(value: unknown): SearchEngine[] {
  if (!Array.isArray(value)) return [];
  const builtin = [...BUILTIN_SEARCH_ENGINES, ...BUILTIN_SITE_SEARCH];
  const engines: SearchEngine[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const { id, name, keyword, url, suggestUrl } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !id || typeof name !== 'string' || typeof keyword !== 'string' || typeof url !== 'string') continue;
    const engine: SearchEngine = { id, name, keyword: keyword.trim(), url: url.trim() };
    const others = engines.map((e) => ({ name: e.name, keyword: e.keyword }));
    if (engines.some((e) => e.id === id) || Object.keys(engineProblems(engine, others)).length) continue;
    const suggest = typeof suggestUrl === 'string' ? suggestUrl.trim() : builtin.find((b) => b.id === id)?.suggestUrl;
    if (suggest !== undefined) engine.suggestUrl = suggest && !templateProblem(suggest) ? suggest : '';
    engines.push(engine);
  }
  return engines;
}

/** At most this many of an engine's suggestions. */
export const MAX_ENGINE_SUGGESTIONS = 8;

/** One of an engine's suggestions: a search, or (`url`) a site to open. */
export interface EngineSuggestion {
  text: string;
  /** The engine's own relevance, on Chrome's scale (Google's `google:suggestrelevance`). */
  relevance?: number;
  /** A site the engine suggests (Google's NAVIGATION), with its title when given. */
  url?: string;
  title?: string;
}

/**
 * An OpenSearch suggestions answer, `[text, [suggestion, …], [description, …], …]`, as its
 * suggestions, best first. Google's `client=chrome` adds `{ "google:suggestrelevance": […],
 * "google:suggesttype": ["QUERY" | "NAVIGATION" | …] }` as the fifth item: the relevance is kept,
 * a NAVIGATION is a site, and other kinds but queries (a calculator's answer) are left out.
 */
export function parseSuggestions(json: unknown): EngineSuggestion[] {
  if (!Array.isArray(json) || !Array.isArray(json[1])) return [];
  const extra = json[4] && typeof json[4] === 'object' ? (json[4] as Record<string, unknown>) : {};
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const relevances = list(extra['google:suggestrelevance']);
  const types = list(extra['google:suggesttype']);
  const descriptions = list(json[2]);
  const seen = new Set<string>();
  const suggestions: EngineSuggestion[] = [];
  json[1].forEach((item: unknown, i: number) => {
    if (typeof item !== 'string') return;
    const text = item.trim();
    if (!text || text.length > 2048 || seen.has(text.toLowerCase())) return;
    const type = types[i];
    if (type !== undefined && type !== 'QUERY' && type !== 'NAVIGATION' && type !== 'ENTITY') return;
    const relevance = typeof relevances[i] === 'number' && Number.isFinite(relevances[i]) ? (relevances[i] as number) : undefined;
    const suggestion: EngineSuggestion = { text, relevance };
    if (type === 'NAVIGATION') {
      if (engineHome(text) === null) return; // http(s) only
      suggestion.url = text;
      const title = typeof descriptions[i] === 'string' ? (descriptions[i] as string).trim() : '';
      if (title) suggestion.title = title;
    } else if (text.length > 200) {
      return;
    }
    seen.add(text.toLowerCase());
    suggestions.push(suggestion);
  });
  // Sorting is stable: without relevances the engine's order stays.
  suggestions.sort((a, b) => (b.relevance ?? 0) - (a.relevance ?? 0));
  return suggestions.slice(0, MAX_ENGINE_SUGGESTIONS);
}

/** A fresh id for an engine the user adds. */
export function newEngineId(engines: readonly SearchEngine[]): string {
  let n = engines.length + 1;
  while (engines.some((e) => e.id === `custom-${n}`)) n++;
  return `custom-${n}`;
}
