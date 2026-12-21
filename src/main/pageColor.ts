import { WebContentsView, NativeImage } from 'electron';

/**
 * The colour a page shows at its top, for the title bar's "Match page" colour
 * (windowControls.ts): the page's <meta name="theme-color"> if it has one, else
 * the most common colour of its top SAMPLE_HEIGHT pixels, sampled shortly after
 * it stops loading. After a navigation the old colour stays until the new one is
 * known, so the bar does not flash.
 */

interface PageColorState {
  theme: string | null;
  sampled: string | null;
  /** The page navigated since `sampled` was taken. */
  stale: boolean;
  sampling: boolean;
  onChange: () => void;
}

/** Top rows of the page to sample, in DIP: enough that a thin accent stripe does not win. */
const SAMPLE_HEIGHT = 8;
/** Let the page paint after it stops loading. */
const SAMPLE_DELAY_MS = 250;

const states = new WeakMap<Electron.WebContents, PageColorState>();

/**
 * The page's colour, or null while unknown. Starts sampling when needed and calls
 * onChange when the colour changes (the latest onChange passed wins).
 */
export function pageColor(view: WebContentsView, onChange: () => void): string | null {
  // Inside a page's 'destroyed' (a grant of agentAccess.ts ending on quit redraws the title bar),
  // a view's webContents is already undefined, whatever its type says.
  const wc = view.webContents as Electron.WebContents | undefined;
  if (!wc || wc.isDestroyed()) return null;
  let state = states.get(wc);
  if (!state) {
    const s: PageColorState = { theme: null, sampled: null, stale: true, sampling: false, onChange };
    wc.on('did-change-theme-color', (_event, color) => {
      s.theme = color;
      s.onChange();
    });
    const invalidate = () => { s.stale = true; };
    wc.on('did-navigate', invalidate);
    wc.on('did-navigate-in-page', invalidate);
    states.set(wc, s);
    state = s;
  }
  state.onChange = onChange;
  if (state.theme) return state.theme;
  if (state.stale && !state.sampling && !wc.isLoading()) sample(view, state);
  return state.sampled;
}

function sample(view: WebContentsView, state: PageColorState) {
  state.sampling = true;
  setTimeout(async () => {
    try {
      const wc = view.webContents;
      // Loading again: the next did-stop-loading asks for the colour again.
      if (wc.isDestroyed() || wc.isLoading()) return;
      const { width } = view.getBounds();
      if (width <= 0) return;
      const color = dominantColor(await wc.capturePage({ x: 0, y: 0, width, height: SAMPLE_HEIGHT }));
      if (!color) return;
      state.stale = false;
      if (color === state.sampled) return;
      state.sampled = color;
      if (!state.theme) state.onChange();
    } catch {
      // A view that is not painted (not in a window) cannot be captured; try on the next call.
    } finally {
      state.sampling = false;
    }
  }, SAMPLE_DELAY_MS);
}

/** Most common opaque colour of the image as #rrggbb, or null for an empty image. */
function dominantColor(image: NativeImage): string | null {
  if (image.isEmpty()) return null;
  const bitmap = image.toBitmap(); // BGRA
  const counts = new Map<number, number>();
  let best = -1;
  let bestCount = 0;
  for (let i = 0; i + 3 < bitmap.length; i += 4) {
    if (bitmap[i + 3] < 255) continue;
    const rgb = (bitmap[i + 2] << 16) | (bitmap[i + 1] << 8) | bitmap[i];
    const count = (counts.get(rgb) ?? 0) + 1;
    counts.set(rgb, count);
    if (count > bestCount) {
      bestCount = count;
      best = rgb;
    }
  }
  return best < 0 ? null : '#' + best.toString(16).padStart(6, '0');
}
