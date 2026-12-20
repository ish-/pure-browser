import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { readJson } from './extensionLocale';
import { writeFileAtomic } from './writeFileAtomic';

/**
 * Which sites an extension may read and change, as Chrome's "This can read and change site data"
 * sets it: when you click the extension, on specific sites, or on all sites.
 *
 * Electron 45 cannot withhold host permissions at run time (no API in session.extensions, no
 * activeTab grant on a click). So the only lever is the manifest: an extension restricted to some
 * sites gets a manifest.json whose host permissions and content script matches are narrowed to
 * those sites, and is loaded again (extensionMenu.ts). The manifest as published is kept beside it
 * in ORIGINAL_MANIFEST; with access to all sites again it goes back. prepareOnLoad wraps
 * session.extensions.loadExtension, so every load (startup, an install from the Web Store, turning
 * it on, an update) gets its manifest first, and no extension runs a moment with more.
 *
 * Saved in extension-site-access.json: `{ id: { all?, sites } }`, the user's choice. Without one,
 * an extension that asks for every site (`<all_urls>`, `*://*\/*`…) waits for a click, and one
 * that asks for some sites has them. Sites are rules: `example.com` (with its `www.`) or
 * `*.example.com` (with every subdomain). Sites granted by a click last until quit (`temporary`).
 */

/** The published manifest, beside the narrowed manifest.json. No leading `_`: Chromium reserves those names. */
export const ORIGINAL_MANIFEST = 'manifest.sygn-original.json';

/** What the extension's menu shows checked for a page. */
export type SiteAccess = 'click' | 'site' | 'all';
/** What browser://extensions shows: Chrome's three choices. */
export type SiteAccessMode = 'click' | 'specific' | 'all';

/** Everything browser://extensions shows about an extension's sites. */
export interface SiteAccessDetails {
  mode: SiteAccessMode;
  /** No choice made: the default (a click for an extension that asks for every site). */
  byDefault: boolean;
  /** It asks for every site, so any site can be allowed. */
  asksForAll: boolean;
  /** Match patterns it asks for, as published: host permissions and content scripts. */
  asks: string[];
  /** Sites allowed besides clicks (rules). */
  allowed: string[];
  /** Sites a click gave it until quit. */
  untilQuit: string[];
  /** `optional_host_permissions`: Electron never grants these (docs/EXTENSIONS.md, chrome.permissions). */
  optional: string[];
}

interface Entry {
  /** Chosen On All Sites: kept, so the default does not restrict it again. */
  all?: true;
  /** Rules of the sites it may read and change besides clicks. */
  sites: string[];
}

let store: Record<string, Entry> | null = null;
/** Sites granted by a click on the extension, until quit. */
const temporary = new Map<string, Set<string>>();

const storeFile = () => path.join(app.getPath('userData'), 'extension-site-access.json');
const EXTENSION_ID = /^[a-p]{32}$/;

function entries(): Record<string, Entry> {
  if (store) return store;
  const saved = readJson(storeFile());
  store = {};
  if (saved && typeof saved === 'object') {
    for (const [id, entry] of Object.entries(saved as Record<string, { all?: unknown; sites?: unknown }>)) {
      const sites = Array.isArray(entry?.sites) ? entry.sites.filter((s): s is string => typeof s === 'string') : [];
      store[id] = entry?.all === true ? { all: true, sites } : { sites };
    }
  }
  return store;
}

function save() {
  writeFileAtomic(storeFile(), JSON.stringify(entries(), null, 2));
}

/* ────── Sites and rules ────── */

/** The site of a page: its host without `www.`, for http(s) only; null for any other page. */
export function siteOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.hostname.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

/** A host part of a match pattern: `*` for any host, `sub` for the host and its subdomains. */
interface HostPattern {
  host: string;
  sub: boolean;
}

/** `example.com` stands for itself and its `www.` (not an address or a single label); `*.example.com` for it and every subdomain. */
function hostsOfRule(rule: string): HostPattern[] {
  if (rule.startsWith('*.')) return [{ host: rule.slice(2), sub: true }];
  const plain = rule.includes('.') && !/^[\d.]+$/.test(rule) && !rule.startsWith('[');
  return plain ? [{ host: rule, sub: false }, { host: `www.${rule}`, sub: false }] : [{ host: rule, sub: false }];
}

const hostIn = (p: HostPattern, host: string) =>
  p.host === '*' || (p.sub ? host === p.host || host.endsWith(`.${p.host}`) : host === p.host);

export function ruleMatchesHost(rule: string, host: string): boolean {
  return hostsOfRule(rule).some((p) => hostIn(p, host.toLowerCase()));
}

function ruleMatchesUrl(rule: string, url: string | undefined): boolean {
  if (!siteOf(url)) return false;
  return ruleMatchesHost(rule, new URL(url!).hostname);
}

const REGEX_CHARS = /[\\^$()|+?{}[\]]/;

/**
 * A site typed on browser://extensions as a rule: `example.com`, `*.example.com`, or a URL or
 * match pattern of one (scheme, port and path dropped). Throws with what to type instead.
 * Not regular expressions: Chromium restricts an extension only through match patterns.
 */
export function parseSiteRule(input: string): string {
  const text = input.trim().toLowerCase();
  if (!text) throw new Error('Type a site, such as example.com or *.example.com');
  if (REGEX_CHARS.test(text)) {
    throw new Error('Regular expressions cannot restrict an extension: Chromium takes match patterns. Type example.com, or *.example.com for every subdomain');
  }
  let host = text.replace(/^[a-z*][a-z0-9+.-]*:\/\//, '').split(/[/?#]/)[0].replace(/:(\d+|\*)$/, '');
  const sub = host.startsWith('*.');
  if (sub) host = host.slice(2);
  else host = host.replace(/^www\./, '');
  if (!host || host === '*') throw new Error('For every site, choose On all sites');
  if (host.includes('*')) throw new Error('A * may only come first, as in *.example.com');
  let parsed: string;
  try {
    parsed = new URL(`http://${host}/`).hostname; // IDN to punycode
  } catch {
    throw new Error(`${input.trim()} is not a site. Type example.com or *.example.com`);
  }
  if (!/^(\[[0-9a-f:.]+\]|[a-z0-9-]+(\.[a-z0-9-]+)*)$/.test(parsed)) {
    throw new Error(`${input.trim()} is not a site. Type example.com or *.example.com`);
  }
  return (sub ? '*.' : '') + parsed;
}

/* ────── Match patterns ────── */

/** Schemes whose patterns name sites; other patterns (file:, chrome-extension:…) are left alone. */
const SITE_SCHEMES = new Set(['*', 'http', 'https', 'ws', 'wss']);

interface Pattern extends HostPattern {
  scheme: string;
  /** With its colon, or ''. */
  port: string;
  path: string;
}

function parsePattern(pattern: string): Pattern | 'all' | null {
  if (pattern === '<all_urls>') return 'all';
  const m = /^(\*|[a-z][a-z0-9+.-]*):\/\/([^/]*)(\/.*)$/.exec(pattern);
  if (!m) return null;
  const [, scheme, authority, pathPart] = m;
  let host = authority;
  let port = '';
  const colon = authority.startsWith('[') ? authority.indexOf(':', authority.indexOf(']')) : authority.lastIndexOf(':');
  if (colon >= 0) {
    host = authority.slice(0, colon);
    port = authority.slice(colon);
  }
  host = host.toLowerCase();
  const sub = host.startsWith('*.');
  return { scheme, host: sub ? host.slice(2) : host, sub, port, path: pathPart };
}

/** A site pattern: `<all_urls>` or one of SITE_SCHEMES. */
function sitePattern(pattern: string): Pattern | null {
  const p = parsePattern(pattern);
  if (p === 'all') return { scheme: '*', host: '*', sub: false, port: '', path: '/*' };
  return p && SITE_SCHEMES.has(p.scheme) ? p : null;
}

const globRegExp = (glob: string) => new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);

/** Whether a match pattern covers an http(s) page (ports and paths included). */
function patternMatchesUrl(pattern: string, url: URL): boolean {
  const p = sitePattern(pattern);
  if (!p) return false;
  const scheme = url.protocol.slice(0, -1);
  if (p.scheme === '*' ? scheme !== 'http' && scheme !== 'https' : p.scheme !== scheme) return false;
  if (!hostIn(p, url.hostname.toLowerCase())) return false;
  if (p.port && p.port !== ':*' && p.port !== `:${url.port || (scheme === 'https' ? '443' : '80')}`) return false;
  return globRegExp(p.path).test(url.pathname + url.search);
}

/** The hosts both match, as one host pattern, or null. */
function intersectHosts(a: HostPattern, b: HostPattern): HostPattern | null {
  if (a.host === '*') return b;
  if (b.host === '*') return a;
  const covers = (outer: HostPattern, inner: HostPattern) =>
    outer.sub ? inner.host === outer.host || inner.host.endsWith(`.${outer.host}`) : !inner.sub && inner.host === outer.host;
  if (covers(a, b)) return b;
  if (covers(b, a)) return a;
  return null;
}

/** A site pattern cut down to one rule: its scheme, port and path, on the hosts both match. */
function narrowSitePattern(p: Pattern, rule: string): string[] {
  return hostsOfRule(rule).flatMap((r) => {
    const h = intersectHosts(p, r);
    return h ? [`${p.scheme}://${h.sub ? '*.' : ''}${h.host}${p.port}${p.path}`] : [];
  });
}

/** Every site pattern in `patterns` cut down to `rules`; other patterns kept as they are. */
function narrowPatterns(patterns: string[], rules: string[]): string[] {
  const result = new Set<string>();
  for (const pattern of patterns) {
    const p = sitePattern(pattern);
    if (!p) {
      result.add(pattern);
      continue;
    }
    for (const rule of rules) for (const narrowed of narrowSitePattern(p, rule)) result.add(narrowed);
  }
  return [...result];
}

/* ────── Manifests ────── */

const strings = (list: unknown): string[] => (Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : []);
const isMatchPattern = (p: string) => p === '<all_urls>' || p.includes('://');

/** The match patterns of the sites a manifest asks for: host permissions (MV2: among the permissions) and content scripts. */
export function declaredSitePatterns(manifest: any): string[] {
  const patterns = new Set([
    ...strings(manifest?.host_permissions),
    ...strings(manifest?.permissions).filter(isMatchPattern),
    ...(Array.isArray(manifest?.content_scripts) ? manifest.content_scripts : []).flatMap((cs: any) => strings(cs?.matches)),
  ]);
  return [...patterns].filter((pattern) => sitePattern(pattern) !== null);
}

function optionalSitePatterns(manifest: any): string[] {
  return [...new Set([...strings(manifest?.optional_host_permissions), ...strings(manifest?.optional_permissions).filter(isMatchPattern)])];
}

/** Whether the manifest asks for any site at all; extensions that do not have no site access to set. */
export const asksForSites = (manifest: any) => declaredSitePatterns(manifest).length > 0;

/** Whether it asks for every site: a pattern of any host. Such an extension waits for a click by default. */
export const asksForAllSites = (manifest: any) => declaredSitePatterns(manifest).some((p) => sitePattern(p)!.host === '*');

/** Whether the manifest asks for this page. */
export function asksForUrl(manifest: any, url: string | undefined): boolean {
  if (!siteOf(url)) return false;
  const u = new URL(url!);
  return declaredSitePatterns(manifest).some((pattern) => patternMatchesUrl(pattern, u));
}

/** Whether a rule meets anything the manifest asks for. */
function asksForRule(manifest: any, rule: string): boolean {
  return declaredSitePatterns(manifest).some((pattern) => narrowSitePattern(sitePattern(pattern)!, rule).length > 0);
}

/** The manifest with its sites cut down to `rules`. A content script left with no match goes. */
function narrowManifest(original: any, rules: string[]): any {
  const manifest = structuredClone(original);
  if (Array.isArray(manifest.host_permissions)) manifest.host_permissions = narrowPatterns(strings(manifest.host_permissions), rules);
  if (Array.isArray(manifest.permissions)) {
    const permissions = strings(manifest.permissions);
    manifest.permissions = [
      ...permissions.filter((p) => !isMatchPattern(p)),
      ...narrowPatterns(permissions.filter(isMatchPattern), rules),
    ];
  }
  if (Array.isArray(manifest.content_scripts)) {
    manifest.content_scripts = manifest.content_scripts
      .map((cs: any) => ({ ...cs, matches: narrowPatterns(strings(cs?.matches), rules) }))
      .filter((cs: any) => cs.matches.length > 0);
    if (manifest.content_scripts.length === 0) delete manifest.content_scripts;
  }
  return manifest;
}

/** The manifest as published: the kept original if the extension was ever restricted, else manifest.json. */
export function originalManifest(dir: string): any {
  return readJson(path.join(dir, ORIGINAL_MANIFEST)) ?? readJson(path.join(dir, 'manifest.json'));
}

/* ────── State ────── */

/** The saved choice, or the default for this manifest. */
function accessOf(id: string, manifest: any): { all: boolean; sites: string[]; byDefault: boolean } {
  const entry = entries()[id];
  if (entry) return { all: entry.all === true, sites: entry.sites, byDefault: false };
  return { all: !asksForAllSites(manifest), sites: [], byDefault: true };
}

/** Rules of the sites it may read and change now, click grants included, or null for all it asks for. */
function allowedRules(id: string, manifest: any): string[] | null {
  const access = accessOf(id, manifest);
  if (access.all) return null;
  return [...new Set([...access.sites, ...(temporary.get(id) ?? [])])];
}

/**
 * Write the manifest.json the extension in `dir` is to load with: narrowed to its allowed sites,
 * or the published one when it may read every site. Returns whether manifest.json changed.
 */
export function prepareManifest(id: string, dir: string): boolean {
  const manifestFile = path.join(dir, 'manifest.json');
  const originalFile = path.join(dir, ORIGINAL_MANIFEST);
  const original = originalManifest(dir);
  if (!original) throw new Error(`${id}: no readable manifest in ${dir}`);
  const rules = allowedRules(id, original);
  if (!rules) {
    if (!fs.existsSync(originalFile)) return false;
    writeFileAtomic(manifestFile, fs.readFileSync(originalFile, 'utf8'));
    fs.rmSync(originalFile, { force: true });
    return true;
  }
  if (!fs.existsSync(originalFile)) writeFileAtomic(originalFile, fs.readFileSync(manifestFile, 'utf8'));
  const next = JSON.stringify(narrowManifest(original, rules), null, 2);
  if (fs.readFileSync(manifestFile, 'utf8') === next) return false;
  writeFileAtomic(manifestFile, next);
  return true;
}

/**
 * Every extension loaded from `extensionsDir/<id>/<version>` gets its manifest prepared first:
 * electron-chrome-web-store loads at startup and right after an install with no hook between
 * unpacking and loading, so the wrap is the one place that sees every load.
 */
export function prepareOnLoad(extensions: Electron.Extensions, extensionsDir: string) {
  const load = extensions.loadExtension.bind(extensions);
  extensions.loadExtension = (dir: string, options?: Electron.LoadExtensionOptions) => {
    const resolved = path.resolve(dir);
    const id = path.basename(path.dirname(resolved));
    if (EXTENSION_ID.test(id) && path.dirname(path.dirname(resolved)) === path.resolve(extensionsDir)) {
      try {
        prepareManifest(id, resolved);
      } catch (err) {
        console.error(`[Extensions] Site access of ${id} not applied:`, err);
      }
    }
    return options ? load(dir, options) : load(dir);
  };
}

/** What the menu shows checked for this page. A site granted by a click counts as "when you click". */
export function siteAccess(id: string, url: string | undefined, manifest: any): SiteAccess {
  const access = accessOf(id, manifest);
  if (access.all) return 'all';
  return access.sites.some((rule) => ruleMatchesUrl(rule, url)) ? 'site' : 'click';
}

/** Whether the extension may read and change this page now, click grants included. */
export function hasAccess(id: string, url: string | undefined, manifest: any): boolean {
  const rules = allowedRules(id, manifest);
  return rules === null || rules.some((rule) => ruleMatchesUrl(rule, url));
}

/** The saved state of one extension, to put back if loading with the new one fails. */
export type SiteAccessSnapshot = { entry?: Entry; temporary?: string[] };

export function snapshotSiteAccess(id: string): SiteAccessSnapshot {
  const entry = entries()[id];
  return {
    entry: entry && { ...entry, sites: [...entry.sites] },
    temporary: temporary.has(id) ? [...temporary.get(id)!] : undefined,
  };
}

export function restoreSiteAccess(id: string, snapshot: SiteAccessSnapshot) {
  if (snapshot.entry) entries()[id] = snapshot.entry;
  else delete entries()[id];
  if (snapshot.temporary) temporary.set(id, new Set(snapshot.temporary));
  else temporary.delete(id);
  save();
}

/** The entry to change: restricted, with the sites it has now (none when it had all). */
function restricted(id: string, manifest: any): Entry {
  const access = accessOf(id, manifest);
  const entry: Entry = { sites: access.all ? [] : [...access.sites] };
  entries()[id] = entry;
  return entry;
}

/**
 * The menu's choice for the page in front, as Chrome's ExtensionContextMenuModel: on all sites
 * lifts the restriction; on the site adds the page's site; when you click takes away every rule
 * and click grant that covers the page. Other sites stay.
 */
export function setSiteAccess(id: string, access: SiteAccess, url: string | undefined, manifest: any) {
  const site = siteOf(url);
  if (access === 'all') {
    entries()[id] = { all: true, sites: [] };
    temporary.delete(id);
  } else {
    const entry = restricted(id, manifest);
    if (site && access === 'site' && !entry.sites.some((rule) => ruleMatchesUrl(rule, url))) entry.sites.push(site);
    if (access === 'click') {
      entry.sites = entry.sites.filter((rule) => !ruleMatchesUrl(rule, url));
      for (const rule of temporary.get(id) ?? []) if (ruleMatchesUrl(rule, url)) temporary.get(id)!.delete(rule);
    }
  }
  save();
}

/** browser://extensions: when you click it (no sites, no click grants) or on all sites. */
export function setSiteAccessMode(id: string, mode: 'click' | 'all') {
  entries()[id] = mode === 'all' ? { all: true, sites: [] } : { sites: [] };
  temporary.delete(id);
  save();
}

/** browser://extensions: allow one more site (as typed; see parseSiteRule). Returns the rule; throws if it is not one it asks for. */
export function addSiteRule(id: string, input: string, manifest: any, name: string): string {
  const rule = parseSiteRule(input);
  if (!asksForRule(manifest, rule)) throw new Error(`${name} does not ask for ${rule}`);
  const entry = restricted(id, manifest);
  if (!entry.sites.includes(rule)) entry.sites.push(rule);
  save();
  return rule;
}

/** browser://extensions: take away an allowed site, or a site a click gave it until quit. */
export function removeSiteRule(id: string, rule: string, untilQuit: boolean, manifest: any) {
  if (untilQuit) temporary.get(id)?.delete(rule);
  else {
    const entry = restricted(id, manifest);
    entry.sites = entry.sites.filter((r) => r !== rule);
  }
  save();
}

/** A click on a restricted extension: its page's site until quit. Returns false if it had it already. */
export function grantUntilQuit(id: string, url: string | undefined, manifest: any): boolean {
  const site = siteOf(url);
  if (!site || hasAccess(id, url, manifest)) return false;
  if (!temporary.has(id)) temporary.set(id, new Set());
  temporary.get(id)!.add(site);
  return true;
}

/** For browser://extensions; null for an extension that asks for no site. */
export function siteAccessDetails(id: string, manifest: any): SiteAccessDetails | null {
  if (!manifest || !asksForSites(manifest)) return null;
  const access = accessOf(id, manifest);
  return {
    mode: access.all ? 'all' : access.sites.length > 0 ? 'specific' : 'click',
    byDefault: access.byDefault,
    asksForAll: asksForAllSites(manifest),
    asks: declaredSitePatterns(manifest),
    allowed: access.all ? [] : [...access.sites],
    untilQuit: access.all ? [] : [...(temporary.get(id) ?? [])],
    optional: optionalSitePatterns(manifest),
  };
}

/** An uninstalled extension: a later install starts from the default again. */
export function forgetSiteAccess(id: string) {
  temporary.delete(id);
  if (!entries()[id]) return;
  delete entries()[id];
  save();
}
