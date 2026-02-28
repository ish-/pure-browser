import { createSignal, onMount, onCleanup, Match, Switch } from 'solid-js';
import type { UiMode } from '../preload/preload-ui';
import { Omnibar } from './components/Omnibar/Omnibar';
import { TabSwitcher, Tab } from './components/TabSwitcher/TabSwitcher';
import { Home } from './components/Home/Home';
import './App.css';

export function App() {
  const [mode, setMode] = createSignal<UiMode>('hidden');
  const [omnibarInitialUrl, setOmnibarInitialUrl] = createSignal<string>('');
  const [omnibarIntent, setOmnibarIntent] = createSignal<'new-tab' | 'current-tab'>('new-tab');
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
        } else if (newMode !== 'omnibar') {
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
      <Switch>
        <Match when={mode() === 'omnibar'}>
          <div class="fixed inset-0 pointer-events-none">
            <Omnibar initialUrl={omnibarInitialUrl()} intent={omnibarIntent()} />
          </div>
        </Match>
        <Match when={mode() === 'tab-switcher'}>
          <div class="fixed inset-0 pointer-events-none">
            <TabSwitcher tabs={tabs()} />
          </div>
        </Match>
        <Match when={mode() === 'home'}>
           <Home />
        </Match>
        <Match when={mode() === 'hidden'}>
           <></>
        </Match>
      </Switch>
    </div>
  );
}
