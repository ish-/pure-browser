/** The search engine until main answers `settings:search-url-template`. */
export const DEFAULT_SEARCH_URL_TEMPLATE = 'https://www.google.com/search?q=%s';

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

/**
 * What typed text opens, as the omnibar does it: a URL as typed (a scheme, `localhost`, an IP, a
 * host with a dot), a local path as its file:// URL (fileUrlOfPath), otherwise a search with the
 * engine's template, whose `%s` takes the query.
 */
export function resolveInput(val: string, searchUrlTemplate: string, homeDir?: string): string {
  const search = () => searchUrlTemplate.replace('%s', encodeURIComponent(val));
  if (/^https?:\/\//i.test(val) || /^file:\/\//i.test(val)) return val;
  if (val.startsWith('browser://')) return val;
  // Before the space check: file names have spaces.
  const fileUrl = fileUrlOfPath(val, homeDir);
  if (fileUrl) return fileUrl;
  if (val.includes(' ')) return search();
  if (val.startsWith('localhost') || /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/.test(val)) return `http://${val}`;
  if (val.includes('.')) return `https://${val}`;
  return search();
}
