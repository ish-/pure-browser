import { View, WebContentsView } from 'electron';

/**
 * Closing the active tab fades it out over the tab that takes its place.
 *
 * A view has no opacity of its own (only windows do), so the page fades itself: the closing view
 * goes back on top of the new tab's, its base background turns transparent, and a user stylesheet
 * animates `opacity` on `:root` to 0. Elements in the top layer (open dialogs, popovers) are not
 * under the root, so they get the animation too. The view is removed and its page closed when the
 * fade ends.
 *
 * Chromium paints the canvas background (the root's, or the body's that spreads to it) outside the
 * root's effects: neither `opacity` nor `filter` on `:root` fades it. So for the fade the canvas
 * background moves into the root: the root and body stop giving the canvas one, and two fixed
 * boxes at the bottom of the root's stacking context paint it instead, `::before` with the colour
 * of the base background they replace (Canvas) and `::after` with the page's own background. A
 * background image that scrolls with the page can be off by the scroll position there.
 *
 * TabManager has already dropped the tab from its state, so events of the dying page find nothing.
 * Until the fade ends the page still takes the mouse; the keyboard is already on the new tab.
 */

/** Length of the fade. */
const FADE_MS = 180;
/**
 * A page that has not answered by then (a busy main thread) is closed without a fade. Preparing
 * took 1–15 ms on GitHub, Wikipedia and YouTube.
 */
const PREPARE_TIMEOUT_MS = 120;
/** Lets the last frame of the fade show before the view goes. */
const END_MARGIN_MS = 40;
const FADE_WORLD_ID = 1719;

const FADE_CSS = `
@keyframes pure-browser-close-fade { to { opacity: 0; } }
:root { animation: pure-browser-close-fade ${FADE_MS}ms ease-out forwards !important; }
:modal { animation: pure-browser-close-fade ${FADE_MS}ms ease-out forwards !important; }
:popover-open { animation: pure-browser-close-fade ${FADE_MS}ms ease-out forwards !important; }
::backdrop { animation: pure-browser-close-fade ${FADE_MS}ms ease-out forwards !important; }
`;

interface CanvasBackground {
  /** The body's background is the one that spreads to the canvas (the root has none). */
  fromBody: boolean;
  /** The computed `background` of the element that gives the canvas its own, or '' if none does. */
  background: string;
}

/**
 * Runs in the page, serialized with toString(): it must not reference anything outside its body.
 * The canvas shows the root's background, or the body's while the root has none.
 */
function canvasBackground(): CanvasBackground | null {
  const clear = (c: string) => c === 'transparent' || /[,/]\s*0\)$/.test(c);
  const has = (s: CSSStyleDeclaration) => !clear(s.backgroundColor) || s.backgroundImage !== 'none';
  const root = document.documentElement;
  if (!root) return null;
  const rootStyle = getComputedStyle(root);
  const bodyStyle = document.body?.localName === 'body' ? getComputedStyle(document.body) : null;
  const fromBody = !has(rootStyle) && !!bodyStyle && has(bodyStyle);
  const style = fromBody ? bodyStyle! : rootStyle;
  return { fromBody, background: has(style) ? style.background || style.backgroundColor : '' };
}

/**
 * Moves the canvas background into the root (see above). The transparent image keeps the body's
 * background from spreading once the root's is gone; `all: initial` keeps the page's own styles
 * for these pseudo-elements out, and `color-scheme: inherit` gives Canvas the page's scheme.
 */
function canvasCss({ fromBody, background }: CanvasBackground): string {
  return `
:root { background: linear-gradient(transparent, transparent) !important; }
${fromBody ? 'body { background: transparent !important; }' : ''}
:root::before, :root::after {
  all: initial !important; color-scheme: inherit !important; content: '' !important;
  position: fixed !important; inset: 0 !important; z-index: -2147483648 !important;
  pointer-events: none !important;
}
:root::before { background: Canvas !important; }
${background ? `:root::after { background: ${background} !important; }` : ''}
`;
}

/**
 * Put the view on top of the other children of `parent`, fade it out, then remove it and close its
 * page. With `ready`, the fade starts once it resolves: the page under it has something to show.
 */
export function fadeOutAndClose(parent: View, view: WebContentsView, ready?: Promise<void>) {
  const wc = view.webContents;
  let ended = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const end = () => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    try { parent.removeChildView(view); } catch (e) {}
    if (!wc.isDestroyed()) wc.close();
  };
  if (wc.isDestroyed() || wc.isCrashed()) return end();

  parent.addChildView(view);
  wc.setAudioMuted(true);

  // Each step leaves the page looking the same until the fade starts: the canvas background moves
  // into the root while the base background is still opaque, and only then does the base go.
  const prepare = async () => {
    const canvas: CanvasBackground | null =
      await wc.executeJavaScriptInIsolatedWorld(FADE_WORLD_ID, [{ code: `(${canvasBackground})()` }]);
    if (ended) return;
    await wc.insertCSS(canvasCss(canvas ?? { fromBody: false, background: '' }), { cssOrigin: 'user' });
    if (ended) return;
    view.setBackgroundColor('#00000000');
    await wc.insertCSS(FADE_CSS, { cssOrigin: 'user' });
  };
  const start = () => {
    if (ended) return;
    timer = setTimeout(end, PREPARE_TIMEOUT_MS);
    prepare().then(() => {
      if (ended) return;
      clearTimeout(timer);
      timer = setTimeout(end, FADE_MS + END_MARGIN_MS);
    }, end);
  };
  if (ready) ready.then(start, start);
  else start();
}
