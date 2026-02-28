import { createSignal, onMount, Show } from 'solid-js';
import './NavGestureIndicator.css';

interface GestureState {
  direction: 'back' | 'forward';
  ratio: number; // 0..1
}

// Half-height of the pill shape in px
const R = 88;
// Maximum horizontal depth (bulge) in px
const MAX_DEPTH = 80;

export function NavGestureIndicator() {
  const [gesture, setGesture] = createSignal<GestureState | null>(null);

  onMount(() => {
    const api = (window as any).browserAPI;
    if (!api?.onNavGesture) return;
    api.onNavGesture((d: GestureState) => setGesture(d));
    api.onNavGestureCancel(() => setGesture(null));
  });

  // Fine-grained reactive computations — re-run whenever gesture() changes
  const depth  = () => (gesture()?.ratio ?? 0) * MAX_DEPTH;
  const isBack = () => gesture()?.direction === 'back';
  const alpha  = () => 0.35 + (gesture()?.ratio ?? 0) * 0.4;

  /**
   * Cubic bezier arc emerging from an edge.
   *
   * Placing both control points at x = depth*2 (mirrored for the right edge)
   * gives perfectly horizontal tangents at both end-points, producing the
   * clean half-capsule shape seen in Safari / Chrome navigation overscroll.
   */
  const pathD = () => {
    const d  = depth();
    const cy = window.innerHeight / 2;
    const W  = window.innerWidth;
    if (isBack()) {
      return `M 0,${cy - R} C ${d * 2},${cy - R} ${d * 2},${cy + R} 0,${cy + R}`;
    }
    return `M ${W},${cy - R} C ${W - d * 2},${cy - R} ${W - d * 2},${cy + R} ${W},${cy + R}`;
  };

  // Chevron arrow pointing in the travel direction
  const arrowPoints = () => {
    const d  = depth();
    const cy = window.innerHeight / 2;
    const W  = window.innerWidth;
    const aw = 13; // arm half-length in px
    if (isBack()) {
      return `${d * 0.65},${cy - aw} ${d * 0.28},${cy} ${d * 0.65},${cy + aw}`;
    }
    return `${W - d * 0.65},${cy - aw} ${W - d * 0.28},${cy} ${W - d * 0.65},${cy + aw}`;
  };

  return (
    <Show when={gesture() !== null}>
      <svg class="nav-gesture-svg" xmlns="http://www.w3.org/2000/svg">
        {/* Bubble fill */}
        <path
          d={pathD()}
          fill={`rgba(175, 175, 175, ${alpha()})`}
          style={{ filter: 'drop-shadow(0 1px 6px rgba(0,0,0,0.18))' }}
        />
        {/* Chevron arrow */}
        <polyline
          points={arrowPoints()}
          fill="none"
          stroke="rgba(35, 35, 35, 0.88)"
          stroke-width="2.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </Show>
  );
}
