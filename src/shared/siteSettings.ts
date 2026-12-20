/**
 * browser://site-settings?site=<origin>: one site's permissions and data, as Chrome's site details
 * (chrome://settings/content/siteDetails?site=…). Opened from the right-click menu of the page's
 * title and URL in the title bar strip, the palette's Site Settings and browser://settings → Site
 * Permissions. The page is src/renderer/components/SiteSettings, its data come from
 * src/main/siteData.ts and src/main/sitePermissions.ts.
 *
 * Imported by the main process and the renderer alike.
 */

export const SITE_SETTINGS_PAGE = 'site-settings';

/**
 * The origin a page's settings are kept under, as sitePermissions.ts keys decisions: http(s)
 * origins, `file://` for local files; null for anything else (browser:// pages, data:, about:).
 */
export function settingsOrigin(pageUrl: string): string | null {
  try {
    const url = new URL(pageUrl);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin;
    return url.protocol === 'file:' ? 'file://' : null;
  } catch {
    return null;
  }
}

/** The page of an origin. Not percent-encoded, so the title bar reads it: an origin has no `&`, `#` or `+`. */
export function siteSettingsUrl(origin: string): string {
  return `browser://${SITE_SETTINGS_PAGE}?site=${origin}`;
}

/** The origin a site-settings URL (`browser://…` or the renderer's `#/…` hash) is about; null if it is none. */
export function siteSettingsOriginOf(url: string): string | null {
  const match = /^(?:browser:\/\/|#\/)site-settings\?(.*)$/.exec(url);
  const site = match ? new URLSearchParams(match[1]).get('site') : null;
  return site ? settingsOrigin(site) : null;
}

/** "example.com", "http://example.com", "Local files": https is the norm, so its scheme is left out. */
export function originLabel(origin: string): string {
  return origin === 'file://' ? 'Local files' : origin.replace(/^https:\/\//, '');
}
