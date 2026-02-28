import { ipcRenderer } from 'electron';

// Minimal preload for tabs. Currently just testing ground.
document.addEventListener('DOMContentLoaded', () => {
    // We can extract title/favicon here later if needed
    // However, Main Process can also extract title.
});

// ---------------------------------------------------------------------------
// Back / forward navigation via horizontal swipe gesture (macOS two-finger)
// With Chromium-style arrow indicator rendered directly in the page DOM.
// ---------------------------------------------------------------------------
(() => {
  // Gesture configuration
  const TRIGGER_THRESHOLD = 240; // px of horizontal scroll needed
  const DEAD_ZONE = 30;          // px to ignore before showing arrows
  const SCROLL_GAP_MS = 200;     // max gap between scroll events to consider them the same swipe

  // Visual constants
  const CIRCLE_SIZE = 42;
  const MAX_TRAVEL  = 38;
  const HIDDEN_POS  = -(CIRCLE_SIZE / 2 + 4);

  // State
  let accDeltaX = 0;
  let gestureId = 0;
  
  // We start in a locked out state. This guarantees that if a navigation just happened,
  // we ignore any residual inertial scrolling from the previous page's swipe
  // until there's an actual 200ms pause.
  let isLockedOut = true;
  let triggered = false;
  let silenceTimer: ReturnType<typeof setTimeout> | null = null;
  
  // Navigation availability (queried asynchronously at gesture start)
  let canGoBack = false;
  let canGoForward = false;
  let navQueried = false;

  // DOM references for the injected indicator
  let host: HTMLDivElement | null = null;
  let shadow: ShadowRoot | null = null;
  let circleEl: HTMLDivElement | null = null;
  let overlayEl: HTMLDivElement | null = null;

  const log = (...args: unknown[]) => console.log('[nav-gesture]', ...args);

  log('preload init – gesture module loaded');

  // ─── Inject indicator DOM (once) ───────────────────────────────────
  function ensureIndicatorDOM() {
    if (host) return;

    host = document.createElement('div');
    host.id = '__nav-gesture-host';
    shadow = host.attachShadow({ mode: 'closed' });

    shadow.innerHTML = `
      <style>
        :host {
          all: initial;
          position: fixed !important;
          inset: 0 !important;
          pointer-events: none !important;
          z-index: 2147483647 !important;
        }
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
          will-change: transform;
        }
        .circle--reached {
          background: rgba(55, 55, 55, 1);
          box-shadow: 0 0 0 3px rgba(130,160,255,0.55),
                      0 2px 10px rgba(0,0,0,0.35);
        }
        .arrow {
          width: 20px;
          height: 20px;
          color: rgba(255,255,255,0.88);
          transition: color 0.12s ease;
        }
        .circle--reached .arrow {
          color: #fff;
        }
        .arrow--forward {
          transform: scaleX(-1);
        }
      </style>
      <div class="overlay" id="overlay">
        <div class="circle" id="circle">
          <svg class="arrow" id="arrow" viewBox="0 0 24 24">
            <polyline
              points="15,6 9,12 15,18"
              fill="none"
              stroke="currentColor"
              stroke-width="2.4"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </div>
      </div>
    `;

    overlayEl = shadow.getElementById('overlay') as HTMLDivElement;
    circleEl  = shadow.getElementById('circle') as HTMLDivElement;

    document.documentElement.appendChild(host);
  }

  // ─── Update visual state ───────────────────────────────────────────
  function showIndicator(direction: 'back' | 'forward', ratio: number) {
    ensureIndicatorDOM();
    if (!overlayEl || !circleEl || !shadow) return;

    host!.style.display = '';

    // Position overlay on correct edge
    overlayEl.className = `overlay overlay--${direction}`;

    // Slide the circle from off-screen to MAX_TRAVEL based on ratio.
    // For "back" (left edge): starts at negative (hidden left), moves positive (into viewport).
    // For "forward" (right edge): starts at positive (hidden right), moves negative (into viewport).
    const travel = HIDDEN_POS + ratio * (MAX_TRAVEL - HIDDEN_POS);
    const offsetX = direction === 'back' ? travel : -travel;
    circleEl.style.transform = `translateX(${offsetX}px)`;

    // Reached state
    if (ratio >= 1) {
      circleEl.classList.add('circle--reached');
    } else {
      circleEl.classList.remove('circle--reached');
    }

    // Flip arrow for forward
    const arrowEl = shadow.getElementById('arrow');
    if (arrowEl) {
      if (direction === 'forward') {
        arrowEl.classList.add('arrow--forward');
      } else {
        arrowEl.classList.remove('arrow--forward');
      }
    }
  }

  function hideIndicator() {
    if (host) {
      host.style.display = 'none';
    }
  }

  // ─── Gesture logic ─────────────────────────────────────────────────
  function markSilence() {
    if (accDeltaX !== 0 || triggered || isLockedOut) {
      log(`silence (id=${gestureId}) – unlocking. was: triggered=${triggered}, locked=${isLockedOut}, acc=${accDeltaX.toFixed(1)}`);
    }
    isLockedOut = false;
    triggered = false;
    accDeltaX = 0;
    navQueried = false;
    gestureId++;
    hideIndicator();
  }

  /**
   * Walk up the DOM from `el` to see if any ancestor (before <html>) is
   * horizontally scrollable AND currently has room to scroll in the direction
   * we're about to consume. If so the page should handle the scroll, not us.
   */
  function isHorizontallyScrollable(el: Element | null, deltaX: number): boolean {
    while (el && el !== document.documentElement) {
      const style = window.getComputedStyle(el);
      const overflowX = style.overflowX;
      if (overflowX === 'auto' || overflowX === 'scroll') {
        const canScrollRight = deltaX > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth;
        const canScrollLeft  = deltaX < 0 && el.scrollLeft > 0;
        if (canScrollRight || canScrollLeft) return true;
      }
      el = el.parentElement;
    }
    return false;
  }

  /** Ask Main whether back/forward is available for this tab. */
  function queryNavAvailability() {
    if (navQueried) return;
    navQueried = true;
    
    // Optimistically assume true so we don't drop the first few pixels of a valid swipe
    canGoBack = true;
    canGoForward = true;
    
    ipcRenderer.invoke('nav-can-navigate').then((res: { canGoBack: boolean; canGoForward: boolean }) => {
      canGoBack = res.canGoBack;
      canGoForward = res.canGoForward;
      log(`canGoBack=${canGoBack}, canGoForward=${canGoForward}`);
    }).catch(() => {
      canGoBack = false;
      canGoForward = false;
    });
  }

  window.addEventListener('wheel', (e: WheelEvent) => {
    // A scroll event arrived! Reset the silence timer
    if (silenceTimer) clearTimeout(silenceTimer);
    silenceTimer = setTimeout(markSilence, SCROLL_GAP_MS);

    // If we are locked out (waiting for silence after page load) 
    // or already triggered navigation during this swipe session, ignore everything.
    if (isLockedOut || triggered) return;

    const absX = Math.abs(e.deltaX);
    const absY = Math.abs(e.deltaY);

    // Skip when vertical scroll clearly dominates (diagonal/accidental)
    if (absY > absX * 2) return;
    // Skip tiny deltas that have no horizontal intent yet
    if (absX < 1) return;

    // Let the page / scrollable child consume the event if it can
    if (isHorizontallyScrollable(e.target as Element, e.deltaX)) {
      log(`id=${gestureId} SKIP scrollable element, deltaX=${e.deltaX.toFixed(1)}`);
      return;
    }

    // Query nav availability once per gesture cycle
    queryNavAvailability();

    accDeltaX += e.deltaX;

    const abs = Math.abs(accDeltaX);
    const direction: 'back' | 'forward' = accDeltaX < 0 ? 'back' : 'forward';

    // Don't show or trigger if navigation is impossible in this direction
    const allowed = direction === 'back' ? canGoBack : canGoForward;
    if (!allowed) {
      // Reset accumulation so the indicator doesn't flash when switching direction
      accDeltaX = 0;
      hideIndicator();
      return;
    }

    // Only show the visual indicator once past the dead zone
    if (abs > DEAD_ZONE) {
      // Map [DEAD_ZONE … TRIGGER_THRESHOLD] → [0 … 1]
      const ratio = Math.min((abs - DEAD_ZONE) / (TRIGGER_THRESHOLD - DEAD_ZONE), 1);
      showIndicator(direction, ratio);
    } else {
      // Still inside dead zone – ensure indicator is hidden
      hideIndicator();
    }

    // deltaX < 0  →  fingers moved right  →  go back
    if (accDeltaX < -TRIGGER_THRESHOLD) {
      triggered = true;
      log(`id=${gestureId} TRIGGER back – accDeltaX=${accDeltaX.toFixed(1)}`);
      ipcRenderer.send('nav-gesture-back');
      hideIndicator();
    // deltaX > 0  →  fingers moved left   →  go forward
    } else if (accDeltaX > TRIGGER_THRESHOLD) {
      triggered = true;
      log(`id=${gestureId} TRIGGER forward – accDeltaX=${accDeltaX.toFixed(1)}`);
      ipcRenderer.send('nav-gesture-forward');
      hideIndicator();
    }
  }, { passive: true });
})();
