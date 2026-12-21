import {
  SEARCH_DEFAULTS, defaultEngine, engineHome, keywordPrefix, searchUrl, type SearchEngine, type SearchEnginesInfo,
} from '@/shared/searchEngines';
import { isOutsideAddress } from '@/shared/address';

/** The engines until main answers `search:engines`. */
export const DEFAULT_SEARCH: SearchEnginesInfo = {
  engines: SEARCH_DEFAULTS.searchEngines,
  defaultId: SEARCH_DEFAULTS.defaultSearchEngine,
  trigger: SEARCH_DEFAULTS.searchKeywordTrigger,
  extensions: [],
  suggest: SEARCH_DEFAULTS.searchSuggestions,
};

/** The engines and shortcuts from main, asked once per mount of a box (the overlay mounts it on every open). */
export function loadSearchEngines(set: (info: SearchEnginesInfo) => void) {
  window.browserAPI?.searchEngines?.().then((info) => info && set(info), () => {});
}

/**
 * The file:// URL of a local path typed as one, as Chrome takes it: absolute (`/…`, not `//…`) or
 * in the home folder (`~`, `~/…`, when `homeDir` is known); null for anything else.
 */
export function fileUrlOfPath(val: string, homeDir?: string): string | null {
  let path: string;
  if (val.startsWith('/') && !val.startsWith('//')) {
    path = val;
  } else if ((val === '~' || val.startsWith('~/')) && homeDir) {
    // C:\Users\me on Windows: /C:/Users/me in a URL.
    const home = homeDir.replace(/\\/g, '/');
    path = (home.startsWith('/') ? home : `/${home}`) + val.slice(1);
  } else {
    return null;
  }
  // The URL parser escapes spaces and non-ASCII; `%`, `#` and `?` here are the file name's own.
  return new URL(`file://${path.replace(/%/g, '%25').replace(/#/g, '%23').replace(/\?/g, '%3F')}`).href;
}

/** What typed text opens, and how it came to that. */
export interface Resolved {
  url: string;
  /** A search: the engine, the shortcut's or the default one, and what it searches for. */
  engine?: SearchEngine;
  query?: string;
}

/**
 * What typed text opens, as the omnibar does it, as Chrome does: a URL as typed (a scheme,
 * `localhost`, an IP, a host with a dot), a local path as its file:// URL (fileUrlOfPath), a
 * search with the engine of a shortcut typed first and a space (unless shortcuts wait for Tab:
 * `trigger`), with nothing after the shortcut its site; otherwise a search with the default
 * engine. The schemes taken without `//`: `about:blank`, `data:` (spaces and all), and `mailto:`,
 * `tel:` and `sms:`, which main gives to the system's app (isOutsideAddress).
 */
export function resolveTyped(val: string, search: SearchEnginesInfo, homeDir?: string): Resolved {
  const searchWith = (engine: SearchEngine, query: string): Resolved => ({ url: searchUrl(engine.url, query), engine, query });
  if (/^https?:\/\//i.test(val) || /^file:\/\//i.test(val)) return { url: val };
  if (val.startsWith('browser://')) return { url: val };
  if (/^about:blank$/i.test(val) || /^data:[^,\s]*,/i.test(val)) return { url: val };
  if (isOutsideAddress(val) && !val.includes(' ')) return { url: val };
  // An IPv6 address in brackets, with a port or a path: [::1]:8080.
  if (/^\[[\da-f:.]+\](:\d+)?([/?#]|$)/i.test(val)) return { url: `http://${val}` };
  // Before the space check: file names have spaces.
  const fileUrl = fileUrlOfPath(val, homeDir);
  if (fileUrl) return { url: fileUrl };
  const keyword = search.trigger === 'space' ? keywordPrefix(val, search.engines) : null;
  if (keyword) {
    const home = keyword.query ? null : engineHome(keyword.match.url);
    return home ? { url: home, engine: keyword.match } : searchWith(keyword.match, keyword.query);
  }
  const engine = defaultEngine(search.engines, search.defaultId);
  if (val.includes(' ')) return searchWith(engine, val);
  if (val.startsWith('localhost') || /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/.test(val)) return { url: `http://${val}` };
  if (val.includes('.')) return { url: `https://${val}` };
  return searchWith(engine, val);
}

/** The URL of resolveTyped. */
export function resolveInput(val: string, search: SearchEnginesInfo, homeDir?: string): string {
  return resolveTyped(val, search, homeDir).url;
}
