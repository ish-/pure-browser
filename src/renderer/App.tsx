import { createSignal, onMount, onCleanup, Match, Switch } from 'solid-js';
import type { UiMode } from '../preload/preload-ui';
import { Omnibar } from './components/Omnibar/Omnibar';
import { TabSwitcher } from './components/TabSwitcher/TabSwitcher';
import './App.css';

export function App() {
  const [mode, setMode] = createSignal<UiMode>('hidden');

  onMount(() => {
    // Listen for mode changes from Main Process
    if (window.browserAPI) {
      window.browserAPI.onModeChanged((newMode: UiMode) => {
        setMode(newMode);
      });
    }

    // Global escape to hide UI
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && mode() !== 'hidden') {
        if (window.browserAPI) {
          window.browserAPI.hideUi();
        } else {
            setMode('hidden')
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    onCleanup(() => window.removeEventListener('keydown', handleKeyDown));
  });

  return (
    <div class="App">
      <Switch>
        <Match when={mode() === 'omnibar'}>
          <Omnibar />
        </Match>
        <Match when={mode() === 'tab-switcher'}>
          <TabSwitcher />
        </Match>
        <Match when={mode() === 'hidden'}>
           {/* Render nothing, pure transparent window */}
           <></>
        </Match>
      </Switch>
    </div>
  );
}
