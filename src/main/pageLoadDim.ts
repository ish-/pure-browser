import type { WebContents } from 'electron';

/**
 * While another page is on its way, the page in front blurs or fades (settings `pageLoadEffect`,
 * `pageLoadBlurPx`, `pageLoadDimMs`, `pageLoadTintColor`, `pageLoadTintOpacity`).
 *
 * - A cross-document navigation of the tab to another domain (a link, the omnibar, back/forward, a
 *   form) dims the page it leaves (dimWhileNavigating). Within a domain nothing dims, nor does a
 *   navigation the page handles itself (pushState, a fragment, the Navigation API's intercept),
 *   which is same-document. The stylesheet goes with the old document when the new one commits;
 *   Chromium is meant to keep showing the old document's last frame, dimmed, until the new one
 *   paints (paint holding; not observed here). A navigation that commits nothing (a download, a
 *   204, an external protocol, Stop) un-dims at did-stop-loading.
 * - A new tab (a link to a new tab, Cmd+T) goes under the tab in front, which stays dimmed until
 *   the new page first paints content (TabManager.switchToTab, 'cover').
 *
 * The page dims itself through a user stylesheet (dimCss), which changes no element of the page:
 * - fade animates `opacity` on `:root`. Chromium paints the canvas background outside the root's
 *   effects, so the page's own background stays and only what is drawn on it fades.
 * - blur lays a fixed box over the page, `:root::after` at the top of the root's stacking context,
 *   whose `backdrop-filter` blurs everything under it and whose background is the tint. A
 *   `filter` on `:root` would blur as well, but it crops its input to the viewport, so the page,
 *   and a tint inside it, fade out towards the edges.
 * Open dialogs and popovers are in the top layer, above the root and its box, so they get the
 * same effect through `filter` or `opacity` of their own.
 */

export type PageLoadEffect = 'blur' | 'fade' | 'off';

export interface PageLoadDim {
  effect: PageLoadEffect;
  /** Blur radius in CSS px, for 'blur'. */
  blurPx: number;
  /** Length of the dimming animation. */
  durationMs: number;
  /** A colour laid over the blurred page ('blur' only): #rrggbb, and its opacity in % (0: none). */
  tintColor: string;
  tintOpacity: number;
}

/**
 * Why a page is dimmed: its own navigation, a new tab waiting under it to paint, or a dialog of
 * the overlay open over it (setting `overlayBackdropType`, TabManager.syncOverlayBlur).
 */
export type DimReason = 'navigation' | 'cover' | 'overlay';

const FADE_OPACITY = 0.5;

function dimCss({ effect, blurPx, durationMs, tintColor, tintOpacity }: PageLoadDim): string {
  const run = (name: string) => `animation: ${name} ${durationMs}ms ease-out forwards !important;`;
  const topLayer = (name: string) => `
:modal { ${run(name)} }
:popover-open { ${run(name)} }
::backdrop { ${run(name)} }`;
  if (effect !== 'blur') {
    return `
@keyframes pure-browser-load-fade { to { opacity: ${FADE_OPACITY}; } }
:root { ${run('pure-browser-load-fade')} }${topLayer('pure-browser-load-fade')}
`;
  }
  // The box's blur and tint come only from the animation: an !important declaration of either
  // (as `all` would make) beats an animation.
  const tint = tintOpacity > 0 ? `color-mix(in srgb, ${tintColor} ${tintOpacity}%, transparent)` : 'transparent';
  return `
@keyframes pure-browser-load-blur {
  from { backdrop-filter: blur(0px); background-color: transparent; }
  to { backdrop-filter: blur(${blurPx}px); background-color: ${tint}; }
}
@keyframes pure-browser-load-blur-top { to { filter: blur(${blurPx}px); } }
:root::after {
  content: '' !important; display: block !important; position: fixed !important; inset: 0 !important;
  width: auto !important; height: auto !important; margin: 0 !important; padding: 0 !important;
  border: 0 !important; transform: none !important; filter: none !important; opacity: 1 !important;
  z-index: 2147483647 !important; pointer-events: none !important;
  ${run('pure-browser-load-blur')}
}${topLayer('pure-browser-load-blur-top')}
`;
}

interface Dim {
  /** insertCSS's key, or null if it failed. */
  key: Promise<string | null>;
  settings: PageLoadDim;
  reasons: Set<DimReason>;
}

/** The dim stylesheet in each page's current document. */
const dims = new WeakMap<WebContents, Dim>();

function insert(wc: WebContents, settings: PageLoadDim, reasons: Set<DimReason>) {
  dims.set(wc, { key: wc.insertCSS(dimCss(settings), { cssOrigin: 'user' }).catch(() => null), settings, reasons });
}

function remove(wc: WebContents, dim: Dim) {
  dim.key.then((key) => {
    if (key && !wc.isDestroyed()) wc.removeInsertedCSS(key).catch(() => {});
  });
}

/** Dim the page's current document for `reason`. A page already dimmed for another reason keeps its one stylesheet. */
export function dimPage(wc: WebContents, reason: DimReason, settings: PageLoadDim) {
  if (settings.effect === 'off' || wc.isDestroyed()) return;
  const dim = dims.get(wc);
  if (dim) dim.reasons.add(reason);
  else insert(wc, settings, new Set([reason]));
}

/** Drop `reason`; the page un-dims, at once, when no reason is left. */
export function undimPage(wc: WebContents, reason: DimReason) {
  const dim = dims.get(wc);
  if (!dim || !dim.reasons.delete(reason) || dim.reasons.size) return;
  dims.delete(wc);
  remove(wc, dim);
}

/**
 * A new document committed: the stylesheet went with the old one. The key is removed anyway, in
 * case insertCSS reached the renderer after the commit. A page still covering a new tab is dimmed
 * again.
 */
function documentReplaced(wc: WebContents) {
  const dim = dims.get(wc);
  if (!dim) return;
  dims.delete(wc);
  remove(wc, dim);
  dim.reasons.delete('navigation');
  if (dim.reasons.size && !wc.isDestroyed()) insert(wc, dim.settings, dim.reasons);
}

/** The URL's host without `www.` and with its port; for a URL without a host (file:, data:), its scheme. */
function domainOf(url: string): string {
  try {
    const u = new URL(url);
    return u.host.replace(/^www\./, '') || u.protocol;
  } catch {
    return url;
  }
}

/** Dim the tab's page from the start of each cross-document navigation to another domain until the next page shows. */
export function dimWhileNavigating(wc: WebContents, settings: () => PageLoadDim) {
  wc.on('did-start-navigation', ({ isMainFrame, isSameDocument, url }) => {
    if (!isMainFrame || isSameDocument) return;
    const current = wc.getURL();
    // No URL yet: the first load of a new view, with nothing on screen to dim.
    if (!current || domainOf(url) === domainOf(current)) return;
    dimPage(wc, 'navigation', settings());
  });
  wc.on('did-navigate', () => documentReplaced(wc));
  wc.on('did-stop-loading', () => undimPage(wc, 'navigation'));
}
