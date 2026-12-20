import { ipcRenderer } from 'electron';
import { watchProtectedContent } from './drmNotice';
import { watchPasskeyRequests } from './passkeyRequests';
import { holdMediaUntilShown } from './backgroundMedia';
import { drawLoadErrorPage } from './errorPage';
import { closedShadow, h } from './shadowDom';
import { answerLifecycleQuestions } from './tabLifecycle';
import { followLinksOnAltClick } from './altClick';
import { openDroppedFiles } from './fileDrop';

watchProtectedContent();
// A sheet with Cancel while the page waits for a passkey, which Electron shows nothing for (passkeyRequests.ts).
watchPasskeyRequests();
// A background tab's media waits until the tab is shown (backgroundMedia.ts).
holdMediaUntilShown();
// Alt+click on a link follows it instead of downloading it, unless the page took the click (altClick.ts).
followLinksOnAltClick();
// Files and links dropped on the page open in new tabs, unless the page takes them (fileDrop.ts).
openDroppedFiles();
// Whether the page holds typed text or Web Locks, before it freezes or sleeps (src/main/tabLifecycle.ts).
answerLifecycleQuestions();
// Only in Chromium's chrome-error:// document of a failed load (src/main/loadErrors.ts).
drawLoadErrorPage();

// Tells main when the page first paints content: a new tab waits under the dimmed tab in front
// until then (TabManager.pendingShow). Nothing reaches the page.
new PerformanceObserver((list, observer) => {
  if (!list.getEntriesByName('first-contentful-paint').length) return;
  observer.disconnect();
  ipcRenderer.send('tab:first-paint');
}).observe({ type: 'paint', buffered: true });

// Tells main when the page has drawn a frame after its tab was shown ('tab:shown'): a tab that was
// hidden waits under the tab in front until then (TabManager.pendingShow). By the second animation
// frame the first one is drawn. Not on `visibilitychange`: in a page hidden for a while it can come
// a second late. Nothing reaches the page. Same in preload-ui, for browser:// pages.
ipcRenderer.on('tab:shown', () => {
  requestAnimationFrame(() => requestAnimationFrame(() => ipcRenderer.send('tab:frame')));
});

// Task manager (src/main/tasks.ts): this process's footprint and V8 heap, which only it can ask for.
// Nothing reaches the page. Same handler in preload-ui and preload-extension-compat: preloads cannot share a chunk.
ipcRenderer.on('tasks:measure', async (_event, id: number) => {
  const memory = await process.getProcessMemoryInfo().catch(() => undefined);
  const heap = process.getHeapStatistics();
  ipcRenderer.send('tasks:measured', id, { pid: process.pid, footprintKb: memory?.private, jsAllocatedKb: heap.totalHeapSize, jsUsedKb: heap.usedHeapSize });
});

// Minimal preload for tabs. Currently just testing ground.
document.addEventListener('DOMContentLoaded', () => {
    // We can extract title/favicon here later if needed
    // However, Main Process can also extract title.
});

// ---------------------------------------------------------------------------
// Back / forward by a horizontal two-finger swipe (macOS trackpad), with a
// Chromium-style arrow drawn in the page.
//
// A DOM wheel event has no phase, so the page cannot tell fingers on the pad
// from the inertia after they lift: Blink drops the zero-delta phase events,
// and Electron's `input-event` carries only the event type. The gesture is
// rebuilt from timing and from the shape of the deltas instead:
//
// - A gesture is a run of wheel events with no gap over GESTURE_GAP_MS, or a
//   run of rising deltas after inertia (the fingers touched down again).
// - Its owner is decided once, from the first pixels, as Chromium latches a
//   scroll: a vertical start, a page that cancels the wheel, a box on the
//   scroll chain that can still scroll that way, or overscroll-behavior-x
//   stopping the chain all make the whole gesture the page's.
// - Inertia is a run of smoothly decaying deltas. It does not move the arrow,
//   and its start is taken as the moment the fingers lifted.
// - Navigation is decided on release, not when the threshold is crossed, so
//   pulling back before lifting cancels, as in Chrome. A fast flick commits
//   from a shorter travel.
// - With ⌥/Alt held while the gesture's owner is decided, it goes back or
//   forward across tabs (TabManager.moveInTimeline) instead of in the tab's own
//   history, with a double chevron for an arrow.
// ---------------------------------------------------------------------------
(() => {
  // Tunables. Distances are CSS px of wheel delta, as the page sees them unless pinch-zoomed in.
  const GESTURE_GAP_MS = 150;      // silence that ends a gesture and releases a swipe
  const AXIS_DECIDE_PX = 12;       // travel before the axis is decided
  const AXIS_RATIO = 1.5;          // |x| must exceed |y| by this for a horizontal gesture
  const SHOW_AFTER_PX = 20;        // travel before the arrow starts to slide in
  const COMMIT_PX = 180;           // travel that commits on release
  const FLICK_MIN_PX = 70;         // shorter travel that still commits when released fast
  const FLICK_SPEED = 0.8;         // px/ms at release that counts as a flick
  const DECAY_MIN_RATIO = 0.7;     // a decaying step keeps at least this share of the last delta
  const SUSPECT_STEPS = 3;         // decaying steps that freeze the arrow (maybe released)
  const SUSPECT_DROP = 0.08;       //   ...with at least this total drop
  const INERTIA_STEPS = 6;         // decaying steps that confirm inertia and decide the swipe
  const INERTIA_DROP = 0.2;        //   ...with at least this total drop
  const RESIDUAL_WINDOW_MS = 1500; // after a swipe navigation, a start that does not speed up is its leftover inertia
  const SCROLL_EPS = 1;            // px of scroll room ignored (subpixel layouts)
  const DEBUG = false;

  // Indicator geometry
  const CIRCLE_SIZE = 42;
  const MAX_TRAVEL = 38;
  const HIDDEN_POS = -(CIRCLE_SIZE / 2 + 4);
  const LEAVE_MS = 180;

  type Dir = 'back' | 'forward';
  type Phase = 'pending' | 'swipe' | 'page' | 'done';

  interface NavInfo {
    canGoBack: boolean;
    canGoForward: boolean;
    backClosesTab: boolean;     // back closes the tab and returns to its opener (TabManager.backClosesTab)
    canGoBackAcrossTabs: boolean;     // the window's places across tabs, for the swipe with ⌥
    canGoForwardAcrossTabs: boolean;
    swipeEnabled: boolean;      // macOS "Swipe between pages" with two fingers
    sinceGestureNavMs: number | null;  // since this tab last navigated by swipe; null: never
  }
  const NO_NAV: NavInfo = {
    canGoBack: false, canGoForward: false, backClosesTab: false,
    canGoBackAcrossTabs: false, canGoForwardAcrossTabs: false,
    swipeEnabled: false, sinceGestureNavMs: null,
  };

  /** Tracks whether the deltas decay like inertia. `mag` is the delta size on the gesture's axis. */
  interface Decay {
    prev: number;
    speed: number;       // px/ms, smoothed: a single interval jitters by a few ms
    steps: number;       // consecutive decaying steps
    startMag: number;    // delta size when the decay began
    startSpeed: number;  // px/ms when the decay began: the release speed
    rises: number;       // consecutive clearly rising steps
    suspect: boolean;
    inertia: boolean;    // sticky for the gesture
  }

  interface Gesture {
    phase: Phase;
    lastTs: number;
    path: Element[];        // scroll chain of the first event
    events: WheelEvent[];   // while pending, to read defaultPrevented once dispatched
    last: WheelEvent | null;
    sumX: number;
    sumY: number;
    nav: NavInfo | null;
    navAsked: boolean;
    horizontal: boolean;    // decided on the x axis
    dir: Dir;
    travel: number;         // toward `dir`, fingers and all
    shown: number;          // what the arrow shows; frozen while inertia is suspected
    decay: Decay;
    fresh: boolean;         // split off by fingers back on the pad: not leftover inertia
    acrossTabs: boolean;    // ⌥ held while pending: through the window's places across tabs
  }

  let gesture: Gesture | null = null;
  let silenceTimer: ReturnType<typeof setTimeout> | null = null;

  const log: (...args: unknown[]) => void = DEBUG ? (...args) => console.log('[nav-gesture]', ...args) : () => {};

  // ─── Indicator ─────────────────────────────────────────────────────
  let host: HTMLDivElement | null = null;
  let overlayEl: HTMLDivElement | null = null;
  let circleEl: HTMLDivElement | null = null;
  let arrowEl: Element | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | null = null;

  const INDICATOR_CSS = `
    .overlay {
      position: fixed;
      top: 0; bottom: 0;
      width: 60px;
      display: flex;
      align-items: center;
      pointer-events: none;
    }
    .overlay--back    { left: 0;  justify-content: flex-start; }
    .overlay--forward { right: 0; justify-content: flex-end;   }
    .circle {
      width: ${CIRCLE_SIZE}px;
      height: ${CIRCLE_SIZE}px;
      border-radius: 50%;
      background: rgba(66, 66, 66, 0.92);
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 2px 8px rgba(0,0,0,0.28);
      transition: background 0.12s ease, box-shadow 0.12s ease;
      will-change: transform, opacity;
    }
    .circle--reached {
      background: rgba(55, 55, 55, 1);
      box-shadow: 0 0 0 3px rgba(130,160,255,0.55),
                  0 2px 10px rgba(0,0,0,0.35);
    }
    .circle--leaving {
      transition: transform ${LEAVE_MS}ms ease-out, opacity ${LEAVE_MS}ms ease-out,
                  background 0.12s ease, box-shadow 0.12s ease;
    }
    .arrow {
      width: 20px;
      height: 20px;
      color: rgba(255,255,255,0.88);
      transition: color 0.12s ease;
    }
    .circle--reached .arrow { color: #fff; }
    .arrow--forward { transform: scaleX(-1); }
    .arrow .close, .arrow .across, .arrow--close polyline, .arrow--across polyline { display: none; }
    .arrow--close .close, .arrow--across .across { display: inline; }
  `;

  function ensureIndicator(): boolean {
    if (!host) {
      // Built whole before it is kept: a half-built indicator must not stay behind.
      const el = document.createElement('div');
      // Inline !important beats any page rule that matches the host.
      el.style.cssText = 'all: initial !important; position: fixed !important; inset: 0 !important;'
        + ' pointer-events: none !important; z-index: 2147483647 !important;';
      const stroke = { fill: 'none', stroke: 'currentColor', 'stroke-width': '2.4', 'stroke-linecap': 'round' };
      const arrow = h('svg:svg', { class: 'arrow', viewBox: '0 0 24 24' },
        h('svg:polyline', { ...stroke, points: '15,6 9,12 15,18', 'stroke-linejoin': 'round' }),
        h('svg:path', { ...stroke, class: 'close', d: 'M7,7 L17,17 M17,7 L7,17' }),
        h('svg:path', { ...stroke, class: 'across', d: 'M12,6 L6,12 L12,18 M18,6 L12,12 L18,18', 'stroke-linejoin': 'round' }),
      );
      const circle = h('div', { class: 'circle' }, arrow) as HTMLDivElement;
      const overlay = h('div', { class: 'overlay' }, circle) as HTMLDivElement;
      closedShadow(el, INDICATOR_CSS).append(overlay);
      [host, overlayEl, circleEl, arrowEl] = [el, overlay, circle, arrow];
    }
    // A page that rebuilds <html> (document.open, hydrating the whole document) drops the host.
    if (!host.isConnected) {
      if (!document.documentElement) return false;
      document.documentElement.appendChild(host);
    }
    return true;
  }

  const indicatorVisible = () => !!host && host.isConnected && host.style.display !== 'none';

  /**
   * The host covers what is on screen. Pinch zoom moves the visible part over the page and
   * magnifies what the page draws: zoomed in, the host covers just the visible part, scaled
   * back down so that the arrow keeps its size. Its transform also makes it the containing
   * block of the fixed `.overlay`.
   */
  function fitIndicator(el: HTMLDivElement) {
    const vv = window.visualViewport;
    const box: Record<string, string> = vv && vv.scale > 1
      ? {
          left: `${vv.offsetLeft}px`, top: `${vv.offsetTop}px`, right: 'auto', bottom: 'auto',
          width: `${vv.width * vv.scale}px`, height: `${vv.height * vv.scale}px`,
          transform: `scale(${1 / vv.scale})`,
        }
      : { left: '0', top: '0', right: '0', bottom: '0', width: 'auto', height: 'auto', transform: 'none' };
    for (const [prop, value] of Object.entries(box)) el.style.setProperty(prop, value, 'important');
    el.style.setProperty('transform-origin', '0 0', 'important');
  }

  function circleOffset(dir: Dir, ratio: number): number {
    const x = HIDDEN_POS + ratio * (MAX_TRAVEL - HIDDEN_POS);
    return dir === 'back' ? x : -x;
  }

  const progress = (travel: number) =>
    Math.min(Math.max((travel - SHOW_AFTER_PX) / (COMMIT_PX - SHOW_AFTER_PX), 0), 1);

  /**
   * The arrow follows the fingers: no transition on transform.
   * @param mark What releasing does besides moving in the tab's history: closes the tab (back with
   *   nothing to go back to), a cross; moves across tabs (⌥ held), a double chevron.
   */
  function showIndicator(dir: Dir, travel: number, mark: 'close' | 'across' | null) {
    const ratio = progress(travel);
    // Touch the page DOM only once there is something to show.
    const appearing = !indicatorVisible();
    if (ratio <= 0 && appearing) return;
    if (!ensureIndicator()) return;
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
    if (appearing) fitIndicator(host!);
    host!.style.removeProperty('display');
    overlayEl!.className = `overlay overlay--${dir}`;
    arrowEl!.classList.toggle('arrow--forward', dir === 'forward');
    arrowEl!.classList.toggle('arrow--close', mark === 'close');
    arrowEl!.classList.toggle('arrow--across', mark === 'across');
    circleEl!.className = travel >= COMMIT_PX ? 'circle circle--reached' : 'circle';
    circleEl!.style.transform = `translateX(${circleOffset(dir, ratio)}px)`;
    circleEl!.style.opacity = '1';
  }

  /** On release: slide back to the edge on cancel, go on and fade on commit. */
  function releaseIndicator(dir: Dir, committed: boolean) {
    if (!indicatorVisible()) return;
    circleEl!.classList.add('circle--leaving');
    if (committed) {
      circleEl!.classList.add('circle--reached');
      circleEl!.style.transform = `translateX(${circleOffset(dir, 1)}px) scale(1.15)`;
    } else {
      circleEl!.style.transform = `translateX(${circleOffset(dir, 0)}px)`;
    }
    circleEl!.style.opacity = '0';
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      hideTimer = null;
      host?.style.setProperty('display', 'none', 'important');
    }, LEAVE_MS);
  }

  // ─── Inertia detection ─────────────────────────────────────────────
  function newDecay(mag: number): Decay {
    return { prev: mag, speed: mag / 16, steps: 0, startMag: mag, startSpeed: 0, rises: 0, suspect: false, inertia: false };
  }

  /** `reversed`: the fingers moved against the gesture. Inertia never does that. */
  function trackDecay(d: Decay, mag: number, dt: number, reversed: boolean) {
    const speedBefore = d.speed;
    d.speed = (d.speed + mag / Math.min(Math.max(dt, 8), 50)) / 2;
    if (reversed) {
      d.steps = 0;
      d.rises = 0;
    } else if (mag < d.prev && mag >= d.prev * DECAY_MIN_RATIO) {
      if (d.steps === 0) {
        d.startMag = d.prev;
        d.startSpeed = speedBefore;
      }
      d.steps++;
      d.rises = 0;
    } else if (mag > d.prev + 0.5) {
      // Inertia never speeds up.
      d.steps = 0;
      d.rises = mag > d.prev * 1.2 + 1 ? d.rises + 1 : 0;
    } else if (mag < d.prev * DECAY_MIN_RATIO) {
      // A sharp drop is braking fingers, not inertia.
      d.steps = 0;
      d.rises = 0;
    }
    // A plateau (equal deltas) neither breaks nor extends a run.
    d.prev = mag;
    const drop = d.steps > 0 ? 1 - mag / d.startMag : 0;
    d.suspect = d.steps >= SUSPECT_STEPS && drop >= SUSPECT_DROP;
    if (d.steps >= INERTIA_STEPS && drop >= INERTIA_DROP) d.inertia = true;
  }

  // ─── Who owns a horizontal scroll ──────────────────────────────────
  const SCROLLS = new Set(['auto', 'scroll', 'overlay']);
  const NO_USER_SCROLL = new Set(['hidden', 'clip']);

  /** Whether `el` can still scroll toward the left (or right) edge. */
  function hasRoomX(el: Element, towardLeft: boolean, style: CSSStyleDeclaration): boolean {
    const max = el.scrollWidth - el.clientWidth;
    if (max <= SCROLL_EPS) return false;
    // RTL boxes count scrollLeft from 0 at the right edge down to -max.
    const [lo, hi] = style.direction === 'rtl' ? [-max, 0] : [0, max];
    return towardLeft ? el.scrollLeft > lo + SCROLL_EPS : el.scrollLeft < hi - SCROLL_EPS;
  }

  /**
   * True when this horizontal scroll belongs to the page: a box on the chain can still scroll
   * that way, or stops scroll chaining with overscroll-behavior-x, as the viewport does too.
   */
  function pageTakesScroll(path: Element[], towardLeft: boolean): boolean {
    const html = document.documentElement;
    const body = document.body;
    const htmlStyle = getComputedStyle(html);
    // <body>'s overflow goes to the viewport unless <html> sets its own.
    const bodyIsViewport = htmlStyle.overflowX === 'visible' && htmlStyle.overflowY === 'visible';

    for (const el of path) {
      if (el === html || (el === body && bodyIsViewport)) continue;
      const style = getComputedStyle(el);
      const field = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
      if (!field && !SCROLLS.has(style.overflowX) && !SCROLLS.has(style.overflowY)) continue;
      // A scroll container without overflow is not on the chain.
      if (el.scrollWidth - el.clientWidth <= SCROLL_EPS && el.scrollHeight - el.clientHeight <= SCROLL_EPS) continue;
      if ((field || !NO_USER_SCROLL.has(style.overflowX)) && hasRoomX(el, towardLeft, style)) {
        log('page: scrollable box', el);
        return true;
      }
      if (style.overscrollBehaviorX !== 'auto') {
        log('page: overscroll-behavior-x on', el);
        return true;
      }
    }

    // Pinch-zoomed in, the visible part pans over the page before anything scrolls past it.
    const vv = window.visualViewport;
    if (vv && vv.scale > 1) {
      const maxLeft = vv.width * (vv.scale - 1); // the layout viewport is vv.width * vv.scale wide
      if (towardLeft ? vv.offsetLeft > SCROLL_EPS : vv.offsetLeft < maxLeft - SCROLL_EPS) {
        log('page: pinch-zoomed view pans');
        return true;
      }
    }
    const viewportStyle = bodyIsViewport && body ? getComputedStyle(body) : htmlStyle;
    const root = document.scrollingElement ?? html;
    if (!NO_USER_SCROLL.has(viewportStyle.overflowX) && hasRoomX(root, towardLeft, getComputedStyle(root))) {
      log('page: viewport scrolls');
      return true;
    }
    if (htmlStyle.overscrollBehaviorX !== 'auto') {
      log('page: overscroll-behavior-x on <html>');
      return true;
    }
    return false;
  }

  // ─── Gesture ───────────────────────────────────────────────────────
  const shouldCommit = (travel: number, speed: number) =>
    travel >= COMMIT_PX || (travel >= FLICK_MIN_PX && speed >= FLICK_SPEED);

  function startGesture(e: WheelEvent, dx: number, dy: number, fresh = false) {
    const path = e.composedPath().filter((n): n is Element => (n as Node).nodeType === Node.ELEMENT_NODE);
    gesture = {
      phase: 'pending',
      lastTs: e.timeStamp,
      path,
      events: [e],
      last: null,
      sumX: dx,
      sumY: dy,
      nav: null,
      navAsked: false,
      horizontal: false,
      dir: 'back',
      travel: 0,
      shown: 0,
      decay: newDecay(Math.abs(dx) + Math.abs(dy)),
      fresh,
      acrossTabs: e.altKey,
    };
  }

  /** The indicator's mark for the swipe `g` (see showIndicator). */
  const markOf = (g: Gesture) =>
    g.acrossTabs ? 'across' : g.dir === 'back' && g.nav?.backClosesTab ? 'close' : null;

  function toPage(g: Gesture, why: string) {
    log(`page owns the gesture: ${why}`);
    g.phase = 'page';
    g.events = [];
  }

  function askNav(g: Gesture) {
    g.navAsked = true;
    ipcRenderer.invoke('nav-can-navigate').then(
      (nav: NavInfo) => { g.nav = nav; },
      () => { g.nav = NO_NAV; },
    ).then(() => {
      if (g === gesture && g.phase === 'pending') decide(g);
    });
  }

  function decide(g: Gesture) {
    if (g.events.length < 3) return;
    const ax = Math.abs(g.sumX);
    const ay = Math.abs(g.sumY);
    if (ax + ay < AXIS_DECIDE_PX) return;
    if (ax < ay * AXIS_RATIO) return toPage(g, 'vertical');
    g.horizontal = true;
    if (!g.nav) {
      if (!g.navAsked) askNav(g);
      return;
    }
    const dir: Dir = g.sumX < 0 ? 'back' : 'forward';
    if (!g.nav.swipeEnabled) return toPage(g, 'swipe between pages is off in macOS settings');
    const can = g.acrossTabs
      ? (dir === 'back' ? g.nav.canGoBackAcrossTabs : g.nav.canGoForwardAcrossTabs)
      : (dir === 'back' ? g.nav.canGoBack : g.nav.canGoForward);
    if (!can) return toPage(g, `no ${dir} history${g.acrossTabs ? ' across tabs' : ''}`);
    const since = g.nav.sinceGestureNavMs;
    // Fingers starting a swipe speed up; leftover inertia does not, though a page that was not
    // drawing yet gets its first events merged into one big delta, which breaks a run of decay.
    if (since !== null && since < RESIDUAL_WINDOW_MS && !g.fresh && g.decay.rises < 2) {
      g.decay.inertia = true; // so fingers touching down again start a new gesture
      return toPage(g, 'inertia left over from the previous swipe');
    }
    // The last event may still be in dispatch; the others are done.
    if (g.events.slice(0, -1).some((ev) => ev.defaultPrevented)) return toPage(g, 'page cancelled the wheel');
    if (pageTakesScroll(g.path, dir === 'back')) return toPage(g, 'page scrolls');

    g.phase = 'swipe';
    g.dir = dir;
    g.travel = ax;
    g.shown = ax;
    g.events = [];
    log(`swipe ${dir}${g.acrossTabs ? ' across tabs' : ''}`);
    showIndicator(dir, g.shown, markOf(g));
  }

  function finish(g: Gesture, commit: boolean, why: string) {
    log(`${commit ? 'COMMIT' : 'cancel'} ${g.dir} (${why}), shown=${g.shown.toFixed(0)}, speed=${g.decay.startSpeed.toFixed(2)}`);
    g.phase = 'done';
    // Navigate first: the arrow is only drawn, and nothing that goes wrong with it may cancel the swipe.
    if (commit) ipcRenderer.send(g.dir === 'back' ? 'nav-gesture-back' : 'nav-gesture-forward', g.acrossTabs);
    releaseIndicator(g.dir, commit);
  }

  function onSilence() {
    silenceTimer = null;
    const g = gesture;
    if (g?.phase !== 'swipe') return;
    // A busy main thread holds wheel events back past this timer. Blink dispatches the queued
    // ones at the start of the next frame, before rAF callbacks, so decide there if none came.
    // The timeout covers a page that stops rendering (hidden) mid-swipe.
    const seen = g.lastTs;
    const decide = () => {
      // Fingers held still or lifted without inertia: decide on distance alone.
      if (gesture === g && g.phase === 'swipe' && g.lastTs === seen) finish(g, shouldCommit(g.shown, 0), 'silence');
    };
    requestAnimationFrame(decide);
    setTimeout(decide, 1000);
  }

  function onWheel(e: WheelEvent) {
    // Pinch-zoom arrives as ctrl+wheel; line/page deltas come from mouse wheels.
    if (e.ctrlKey || e.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) return;
    // Pinch-zoomed in, the page gets the deltas divided by the scale: back to the fingers' travel.
    const scale = window.visualViewport?.scale ?? 1;
    const dx = e.deltaX * scale;
    const dy = e.deltaY * scale;

    const g0 = gesture;
    if (!g0 || e.timeStamp - g0.lastTs > GESTURE_GAP_MS) {
      if (g0?.phase === 'swipe') finish(g0, shouldCommit(g0.shown, 0), 'gap');
      startGesture(e, dx, dy);
    } else {
      const dt = e.timeStamp - g0.lastTs;
      g0.lastTs = e.timeStamp;
      const toward = g0.phase === 'swipe' ? (g0.dir === 'back' ? -dx : dx) : 0;
      const mag = g0.phase === 'swipe' ? Math.abs(dx) : Math.abs(dx) + Math.abs(dy);
      trackDecay(g0.decay, mag, dt, toward < 0);

      const settled = g0.phase === 'page' || g0.phase === 'done';
      // Inertia never speeds up and never turns back: either means the fingers are on the pad again.
      const turnedBack = g0.horizontal && Math.abs(dx) >= 2 && Math.sign(dx) === -Math.sign(g0.sumX);
      if (settled && ((g0.decay.inertia && g0.decay.rises >= 2) || turnedBack)) {
        log('fingers back on the pad: new gesture');
        startGesture(e, dx, dy, true);
      } else if (g0.phase === 'pending') {
        // ⌥ may go down a moment after the fingers do.
        if (e.altKey) g0.acrossTabs = true;
        g0.sumX += dx;
        g0.sumY += dy;
        g0.events.push(e);
        decide(g0);
      } else if (g0.phase === 'swipe') {
        if (g0.last?.defaultPrevented) {
          finish(g0, false, 'page cancelled the wheel');
        } else {
          g0.travel += toward;
          if (g0.decay.inertia) {
            finish(g0, shouldCommit(g0.shown, g0.decay.startSpeed), 'inertia');
          } else {
            if (!g0.decay.suspect) g0.shown = Math.max(g0.travel, 0);
            showIndicator(g0.dir, g0.shown, markOf(g0));
          }
        }
      }
    }

    gesture!.last = e;
    if (silenceTimer) clearTimeout(silenceTimer);
    silenceTimer = setTimeout(onSilence, GESTURE_GAP_MS);
  }

  // Capture on window runs before any page listener, so a page that stops propagation
  // does not hide the gesture; whether it cancelled the event is read after dispatch.
  window.addEventListener('wheel', onWheel, { passive: true, capture: true });
})();
