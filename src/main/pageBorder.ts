import { BrowserWindow, nativeTheme } from 'electron';
import { STRIP_SYSTEM_BG } from './titleBarPage';

/**
 * The border around the page (settings pageBorderWidth and pageBorderRadius), as Arc draws one:
 * TabManager insets every tab view by the width from the edges of the views' area (the content
 * area, below the pinned title bar strip) and rounds its corners (View.setBorderRadius). What shows
 * in the gap is the window's own background, which BrowserWindow.setBackgroundColor sets in the
 * colour of the setting pageBorderColor: the title bar's (windowControls.ts), the system grey, the
 * active page's (made lighter or darker by pageColorTone, as the title bar's is) or
 * pageBorderCustomColor. The overlay keeps the whole area, but its shade covers the page only
 * (TabManager.sendPageFrame). None in full screen.
 *
 * Not a View of its own under the tabs: the window's own webContents (the pinned strip's page, else
 * an empty one, windowControls.ts) lies over every plain View and paints the window's background,
 * opaque (`backgroundColor` in main.ts), so such a View never showed (#333333 measured in the gap).
 *
 * The border is no handle for moving the window: drag regions come from web pages only.
 */

/** Upper bounds of the settings, also the Settings sliders' ends. */
const MAX_WIDTH = 32;
const MAX_RADIUS = 32;

let borderWidth = 0;
let borderRadius = 0;

/** Setting pageBorderColor. */
export type PageBorderColorMode = 'titleBar' | 'system' | 'page' | 'custom';
let colorMode: PageBorderColorMode = 'titleBar';
let customColor = '#2e3440';

/** Per window, the border's colour, null for the system grey; windows of TabManager only. */
const colors = new WeakMap<BrowserWindow, string | null>();
let themeWatched = false;

const clamp = (value: unknown, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(max, Math.round(value))) : 0;

/** App-wide: apply the settings. The caller re-lays out every window (TabManager.updateBounds) and refreshes the strips. */
export function setPageBorder(width: unknown, radius: unknown) {
  borderWidth = clamp(width, MAX_WIDTH);
  borderRadius = clamp(radius, MAX_RADIUS);
}

/** App-wide: apply pageBorderColor and pageBorderCustomColor. The caller refreshes the strips, which hand the colour over. */
export function setPageBorderColorMode(mode: unknown, custom: unknown) {
  colorMode = mode === 'system' || mode === 'page' || mode === 'custom' ? mode : 'titleBar';
  if (typeof custom === 'string' && /^#[0-9a-f]{6}$/i.test(custom)) customColor = custom;
}

/**
 * The border's colour under pageBorderColor, null for the system grey, from the title bar's
 * colour and the page's as the title bar would show it. `page` is asked only in 'page' mode.
 */
export function pageBorderColor(titleBar: string | null, page: () => string | null): string | null {
  switch (colorMode) {
    case 'system': return null;
    case 'page': return page();
    case 'custom': return customColor;
    default: return titleBar;
  }
}

/** Whether pages get a border at all; the pinned strip then drops its bottom edge, which would cross it. */
export function hasPageBorder(): boolean {
  return borderWidth > 0;
}

/** The border's width in `win` now, none in full screen: the pinned strip ends sooner above it (windowControls.ts). */
export function pageBorderWidth(win: BrowserWindow): number {
  return inset(win);
}

/** The border's width in `win` now: none in full screen. */
function inset(win: BrowserWindow): number {
  return win.isFullScreen() ? 0 : borderWidth;
}

/** Bounds of the tab views inside the border, for the views' `area`. */
export function pageBounds(win: BrowserWindow, area: Electron.Rectangle): Electron.Rectangle {
  const w = inset(win);
  return { x: area.x + w, y: area.y + w, width: Math.max(0, area.width - 2 * w), height: Math.max(0, area.height - 2 * w) };
}

/** Corner radius of the tab views: square without a border, where the page meets the window's edges. */
export function pageRadius(win: BrowserWindow): number {
  return inset(win) > 0 ? borderRadius : 0;
}

/**
 * The border's colour for `win` (from windowControls.ts, through pageBorderColor), null for the
 * system grey: the window's background, set whether or not there is a border, which the tabs hide.
 */
export function setPageBorderColor(win: BrowserWindow, color: string | null) {
  if (colors.has(win) && colors.get(win) === color) return;
  colors.set(win, color);
  paint(win);
  watchTheme();
}

function paint(win: BrowserWindow) {
  if (!win.isDestroyed()) win.setBackgroundColor(colorOf(win));
}

function colorOf(win: BrowserWindow): string {
  // The strip's system colours follow prefers-color-scheme, which follows nativeTheme.
  return colors.get(win) ?? (nativeTheme.shouldUseDarkColors ? STRIP_SYSTEM_BG.dark : STRIP_SYSTEM_BG.light);
}

/** The system grey changes with the system's appearance. */
function watchTheme() {
  if (themeWatched) return;
  themeWatched = true;
  nativeTheme.on('updated', () => {
    for (const win of BrowserWindow.getAllWindows()) if (colors.get(win) === null) paint(win);
  });
}
