import { createSignal, onMount, onCleanup, Match, Switch, Show } from 'solid-js';
import type { UiMode } from '../preload/preload-ui';
import { Omnibar } from './components/Omnibar/Omnibar';
import { TabSwitcher, Tab } from './components/TabSwitcher/TabSwitcher';
import { Home } from './components/Home/Home';
import { History } from './components/History/History';
import { NavGestureIndicator } from './components/NavGestureIndicator/NavGestureIndicator';
import './App.css';

export function App() {
  const [mode, setMode] = createSignal<UiMode>('hidden');
  const [omnibarInitialUrl, setOmnibarInitialUrl] = createSignal<string>('');
  const [omnibarIntent, setOmnibarIntent] = createSignal<'new-tab' | 'current-tab'>('new-tab');
  const [tabSwitcherIntent, setTabSwitcherIntent] = createSignal<'search' | 'navigate'>('search');
  const [tabs, setTabs] = createSignal<Tab[]>([]);

  onMount(() => {
    // Listen for mode changes from Main Process
    if (window.browserAPI) {
      window.browserAPI.onModeChanged((newMode: UiMode, payload?: any) => {
        setMode(newMode);
        if (newMode === 'omnibar' && payload) {
          if (typeof payload.url === 'string') {
            setOmnibarInitialUrl(payload.url);
          } else {
            setOmnibarInitialUrl(''); // reset
          }
          if (payload.intent) {
            setOmnibarIntent(payload.intent);
          }
        } else if (newMode === 'tab-switcher') {
          if (payload && payload.intent) {
            setTabSwitcherIntent(payload.intent);
          } else {
            setTabSwitcherIntent('search');
          }
        } else {
          setOmnibarInitialUrl(''); // reset
          setOmnibarIntent('new-tab');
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
      {/* Navigation gesture indicator – always mounted, manages own visibility */}
      <NavGestureIndicator />

      <Show when={mode() === 'home' || tabs().length === 0}>
        <Home />
      </Show>
      
      <Show when={mode() === 'omnibar'}>
        <div class="fixed inset-0 pointer-events-none">
          <Omnibar initialUrl={omnibarInitialUrl()} intent={omnibarIntent()} />
        </div>
      </Show>
      
      <Show when={mode() === 'tab-switcher'}>
        <div class="fixed inset-0 pointer-events-none">
          <TabSwitcher tabs={tabs()} intent={tabSwitcherIntent()} />
        </div>
      </Show>

      <Show when={mode() === 'history'}>
        <div class="fixed inset-0 pointer-events-auto z-50">
          <History />
        </div>
      </Show>
    </div>
  );
}
