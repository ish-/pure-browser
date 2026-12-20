/** The search engine until main answers `settings:search-url-template`. */
export const DEFAULT_SEARCH_URL_TEMPLATE = 'https://www.google.com/search?q=%s';

/**
 * What typed text opens, as the omnibar does it: a URL as typed (a scheme, `localhost`, an IP, a
 * host with a dot), otherwise a search with the engine's template, whose `%s` takes the query.
 */
export function resolveInput(val: string, searchUrlTemplate: string): string {
  const search = () => searchUrlTemplate.replace('%s', encodeURIComponent(val));
  if (/^https?:\/\//i.test(val) || /^file:\/\//i.test(val)) return val;
  if (val.startsWith('browser://')) return val;
  if (val.includes(' ')) return search();
  if (val.startsWith('localhost') || /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/.test(val)) return `http://${val}`;
  if (val.includes('.')) return `https://${val}`;
  return search();
}
