import { createSignal, onMount, onCleanup, Match, Switch } from 'solid-js';
import type { UiMode } from '../preload/preload-ui';
import { Omnibar } from './components/Omnibar/Omnibar';
import { TabSwitcher, Tab } from './components/TabSwitcher/TabSwitcher';
import './App.css';

export function App() {
  const [mode, setMode] = createSignal<UiMode>('hidden');
  const [omnibarInitialUrl, setOmnibarInitialUrl] = createSignal<string>('');
  const [tabs, setTabs] = createSignal<Tab[]>([]);

  onMount(() => {
    // Listen for mode changes from Main Process
    if (window.browserAPI) {
      window.browserAPI.onModeChanged((newMode: UiMode, payload?: any) => {
        setMode(newMode);
        if (newMode === 'omnibar' && typeof payload === 'string') {
          setOmnibarInitialUrl(payload);
        } else {
          setOmnibarInitialUrl(''); // reset
        }
      });
      window.browserAPI.onTabsUpdated((newTabs: Tab[]) => {
        setTabs(newTabs);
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

  const handleBackdropClick = (e: MouseEvent) => {
    if (e.target === e.currentTarget && mode() !== 'hidden') {
      if (window.browserAPI) {
        window.browserAPI.hideUi();
      } else {
        setMode('hidden');
      }
    }
  };

  return (
    <div class="App" onClick={handleBackdropClick}>
      <Switch>
        <Match when={mode() === 'omnibar'}>
          <Omnibar initialUrl={omnibarInitialUrl()} />
        </Match>
        <Match when={mode() === 'tab-switcher'}>
          <TabSwitcher tabs={tabs()} />
        </Match>
        <Match when={mode() === 'hidden'}>
           {/* Render nothing, pure transparent window */}
           <></>
        </Match>
      </Switch>
    </div>
  );
}
