import { createSignal, onMount, Show } from 'solid-js';
import './NavGestureIndicator.css';

interface GestureState {
  direction: 'back' | 'forward';
  ratio: number; // 0..1
}

/**
 * Chromium-style circular arrow that slides out from the left/right edge
 * while the user accumulates a horizontal swipe threshold.
 *
 * - Diameter: 42 px
 * - Fully hidden (off-screen) at ratio 0, fully revealed at ratio ~0.55,
 *   with extra "overshoot" travel up to ratio 1.
 * - At ratio >= 1 the circle gets a highlight ring to signal "will navigate".
 */

const CIRCLE_SIZE = 42; // px
// How far the circle centre can travel from the screen edge
const MAX_TRAVEL = 38; // px – at ratio 1 the centre is 38 px inside the viewport

export function NavGestureIndicator() {
  const [gesture, setGesture] = createSignal<GestureState | null>(null);

  onMount(() => {
    const api = (window as any).browserAPI;
    if (!api?.onNavGesture) return;
    api.onNavGesture((d: GestureState) => setGesture(d));
    api.onNavGestureCancel(() => setGesture(null));
  });

  const isBack   = () => gesture()?.direction === 'back';
  const ratio    = () => gesture()?.ratio ?? 0;
  const reached  = () => ratio() >= 1;

  /**
   * Translate amount: at ratio 0 the circle centre sits at -CIRCLE_SIZE/2
   * (fully hidden behind the edge). At ratio 1 it sits MAX_TRAVEL px inside.
   */
  const offsetX = () => {
    const hidden = -(CIRCLE_SIZE / 2 + 4); // start just behind the edge
    return hidden + ratio() * (MAX_TRAVEL - hidden);
  };

  return (
    <Show when={gesture() !== null}>
      <div
        class="nav-gesture-overlay"
        classList={{ 'nav-gesture--back': isBack(), 'nav-gesture--forward': !isBack() }}
      >
        <div
          class="nav-gesture-circle"
          classList={{ 'nav-gesture-circle--reached': reached() }}
          style={{
            width: `${CIRCLE_SIZE}px`,
            height: `${CIRCLE_SIZE}px`,
            transform: `translateX(${offsetX()}px)`,
          }}
        >
          {/* Arrow SVG – points left for back, right for forward */}
          <svg
            viewBox="0 0 24 24"
            class="nav-gesture-arrow"
            classList={{ 'nav-gesture-arrow--forward': !isBack() }}
          >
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
    </Show>
  );
}
