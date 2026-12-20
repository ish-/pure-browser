import { session, type WebContents } from 'electron';
import { siteOf as registrableDomain } from './linkHint';
import type { SitePermissionRow } from './sitePermissions';

/*
 * A site's data on browser://site-settings (src/shared/siteSettings.ts): how many cookies and how
 * much storage it keeps, and clearing them, its cache too.
 *
 * Clearing goes through `session.clearData` (Chromium's BrowsingDataRemover) with the site's
 * origin. Chromium removes cookies at the registrable domain (cookies of
 * https://mail.example.com clear every cookie of example.com and its subdomains: Electron's docs,
 * and tested with a cookie of sub.example.com), and the cache and storage of that origin only.
 * The cache it matches by the URL of each entry (tested with two origins on a local server): the
 * files the origin's server sent go, also those other sites' pages loaded from it, while the files
 * the site's pages loaded from other servers (a CDN) stay. Electron's clearData takes no top-level
 * site to clear a partition by. Cache Storage is not among clearData's types: `clearStorageData`
 * with `cachestorage` takes it (tested, with localStorage and IndexedDB gone too).
 */

/** A site's data, as the page shows it. */
export interface SiteDataInfo {
  /** The registrable domain whose cookies are counted (a guess: Electron has no public suffix list). */
  cookieDomain: string;
  /** Cookies of that domain and its subdomains. */
  cookies: number;
  /** Bytes of the origin's quota-managed storage (IndexedDB, Cache Storage, service workers, file systems); null when it could not be read. */
  storageBytes: number | null;
}

export type SiteDataKind = 'cookies' | 'cache' | 'storage';

/** Everything browser://site-settings shows of a site (`site:details` in main.ts). */
export interface SiteDetails {
  origin: string;
  /** "example.com", "Local files" (originLabel). */
  label: string;
  permissions: SitePermissionRow[];
  /** Null for local files. */
  data: SiteDataInfo | null;
}

const isWeb = (origin: string) => /^https?:\/\//.test(origin);

function cookieDomainOf(origin: string): string {
  return registrableDomain(new URL(origin).hostname);
}

async function countCookies(domain: string): Promise<number> {
  const all = await session.defaultSession.cookies.get({});
  return all.filter((cookie) => {
    const d = (cookie.domain ?? '').replace(/^\./, '');
    return d === domain || d.endsWith(`.${domain}`);
  }).length;
}

/**
 * The origin's storage use, through CDP `Storage.getUsageAndQuota` on `via` (the asking page,
 * which shares the default session): Electron does not tell it. The debugger is attached for the
 * one command, unless something else holds it already.
 */
async function storageUsage(origin: string, via: WebContents): Promise<number | null> {
  const dbg = via.debugger;
  let ours = false;
  try {
    if (!dbg.isAttached()) {
      dbg.attach('1.3');
      ours = true;
    }
    const result = await dbg.sendCommand('Storage.getUsageAndQuota', { origin });
    return typeof result?.usage === 'number' ? result.usage : null;
  } catch (err) {
    console.warn('[siteData] storage usage failed:', (err as Error).message);
    return null;
  } finally {
    if (ours && !via.isDestroyed()) {
      try {
        dbg.detach();
      } catch {}
    }
  }
}

/** Null for an origin without cookies or storage of its own (`file://`). */
export async function siteDataInfo(origin: string, via: WebContents): Promise<SiteDataInfo | null> {
  if (!isWeb(origin)) return null;
  const cookieDomain = cookieDomainOf(origin);
  const [cookies, storageBytes] = await Promise.all([countCookies(cookieDomain), storageUsage(origin, via)]);
  return { cookieDomain, cookies, storageBytes };
}

/** Clear some of a site's data; resolves with what is left. */
export async function clearSiteData(origin: string, kinds: SiteDataKind[], via: WebContents): Promise<SiteDataInfo | null> {
  if (!isWeb(origin)) return null;
  const ses = session.defaultSession;
  const dataTypes: NonNullable<Electron.ClearDataOptions['dataTypes']> = [];
  if (kinds.includes('cookies')) dataTypes.push('cookies');
  if (kinds.includes('cache')) dataTypes.push('cache');
  if (kinds.includes('storage')) dataTypes.push('localStorage', 'indexedDB', 'serviceWorkers', 'fileSystems', 'webSQL', 'backgroundFetch');
  if (dataTypes.length > 0) await ses.clearData({ dataTypes, origins: [origin] });
  if (kinds.includes('storage')) await ses.clearStorageData({ origin, storages: ['cachestorage'] });
  return siteDataInfo(origin, via);
}
