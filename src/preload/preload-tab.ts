import { ipcRenderer } from 'electron';

// Minimal preload for tabs. Currently just testing ground.
document.addEventListener('DOMContentLoaded', () => {
    // We can extract title/favicon here later if needed
    // However, Main Process can also extract title.
});

// ---------------------------------------------------------------------------
// Back / forward navigation via horizontal swipe gesture (macOS two-finger)
// ---------------------------------------------------------------------------
(() => {
  // How many accumulated px of horizontal scroll are needed to fire navigation.
  const TRIGGER_THRESHOLD = 60;
  // After this many ms with no wheel events the gesture state is reset.
  const RESET_DELAY_MS = 250;

  let accDeltaX = 0;
  let triggered = false;
  let resetTimer: ReturnType<typeof setTimeout> | null = null;
  let gestureId = 0; // monotonic id per gesture for log correlation

  const log = (...args: unknown[]) => console.log('[nav-gesture]', ...args);

  log('preload init – gesture module loaded');

  function resetGesture() {
    log(`resetGesture (id=${gestureId}) – triggered=${triggered}, accDeltaX=${accDeltaX.toFixed(1)}`);
    // Always tell the UI to hide the indicator, whether or not navigation fired
    ipcRenderer.send('nav-gesture-cancel');
    accDeltaX = 0;
    triggered = false;
    gestureId++;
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

  window.addEventListener('wheel', (e: WheelEvent) => {
    // Restart the inactivity timer on every event
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(resetGesture, RESET_DELAY_MS);

    // Already fired for this gesture – wait for reset
    if (triggered) {
      // Log occasionally to avoid spam (first event after trigger)
      return;
    }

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

    accDeltaX += e.deltaX;

    const abs = Math.abs(accDeltaX);
    // Report visual progress once we have a few px of clear horizontal intent
    if (abs > 4) {
      const direction = accDeltaX < 0 ? 'back' : 'forward';
      const ratio = Math.min(abs / TRIGGER_THRESHOLD, 1);
      ipcRenderer.send('nav-gesture-progress', { direction, ratio });
    }

    // deltaX < 0  →  fingers moved right  →  go back
    if (accDeltaX < -TRIGGER_THRESHOLD) {
      triggered = true;
      log(`id=${gestureId} TRIGGER back – accDeltaX=${accDeltaX.toFixed(1)}`);
      ipcRenderer.send('nav-gesture-back');
      ipcRenderer.send('nav-gesture-cancel'); // hide indicator immediately on trigger
    // deltaX > 0  →  fingers moved left   →  go forward
    } else if (accDeltaX > TRIGGER_THRESHOLD) {
      triggered = true;
      log(`id=${gestureId} TRIGGER forward – accDeltaX=${accDeltaX.toFixed(1)}`);
      ipcRenderer.send('nav-gesture-forward');
      ipcRenderer.send('nav-gesture-cancel');
    }
  }, { passive: true });
})();
