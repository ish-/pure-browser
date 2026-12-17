import { batch, createSignal, onMount, onCleanup, Show } from 'solid-js';
import type { UiMode, AuthPromptInfo } from '../preload/preload-ui';
import { Omnibar } from './components/Omnibar/Omnibar';
import { TabSwitcher, Tab } from './components/TabSwitcher/TabSwitcher';
import { History } from './components/History/History';
import { Extensions } from './components/Extensions/Extensions';
import { FindBar } from './components/FindBar/FindBar';
import { AuthPrompt } from './components/AuthPrompt/AuthPrompt';
import './App.css';

export function App() {
  const [mode, setMode] = createSignal<UiMode>('hidden');
  const [omnibarInitialUrl, setOmnibarInitialUrl] = createSignal<string>('');
  const [omnibarIntent, setOmnibarIntent] = createSignal<'new-tab' | 'current-tab'>('new-tab');
  const [tabSwitcherIntent, setTabSwitcherIntent] = createSignal<'search' | 'navigate'>('search');
  /** Text the switcher opens with: '>' (Cmd+Shift+P) or '@' (Cmd+Shift+O) open another list there. */
  const [tabSwitcherQuery, setTabSwitcherQuery] = createSignal('');
  /** Bumped on every open of the switcher so an already open one resets to the new query. */
  const [tabSwitcherOpenCount, setTabSwitcherOpenCount] = createSignal(0);
  const [tabs, setTabs] = createSignal<Tab[]>([]);
  /** Bumped on every Cmd+F so an already open find bar refocuses. */
  const [findOpenCount, setFindOpenCount] = createSignal(0);
  /** The HTTP authentication request the sign-in prompt shows; a new object for each request, so the form starts empty. */
  const [authRequest, setAuthRequest] = createSignal<AuthPromptInfo | null>(null);

  onMount(() => {
    // Listen for mode changes from Main Process
    if (window.browserAPI) {
      window.browserAPI.onModeChanged((newMode: UiMode, payload?: any) => {
        // Before setMode, so a freshly mounted FindBar sees the new count once.
        if (newMode === 'find') setFindOpenCount((c) => c + 1);
        setAuthRequest(newMode === 'auth' && payload ? payload : null);
        // Same for the switcher: it mounts (or, already open, resets) with this intent and query.
        if (newMode === 'tab-switcher') {
          batch(() => {
            setTabSwitcherIntent(payload?.intent === 'navigate' ? 'navigate' : 'search');
            setTabSwitcherQuery(typeof payload?.query === 'string' ? payload.query : '');
            setTabSwitcherOpenCount((c) => c + 1);
          });
        }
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
        } else if (newMode !== 'tab-switcher') {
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
      <Show when={mode() === 'omnibar'}>
        <div class="fixed inset-0 pointer-events-none">
          <Omnibar initialUrl={omnibarInitialUrl()} intent={omnibarIntent()} />
        </div>
      </Show>
      
      <Show when={mode() === 'tab-switcher'}>
        <div class="fixed inset-0 pointer-events-none">
          <TabSwitcher tabs={tabs()} intent={tabSwitcherIntent()} query={tabSwitcherQuery()} openCount={tabSwitcherOpenCount()} />
        </div>
      </Show>

      <Show when={mode() === 'extensions'}>
        <div class="fixed inset-0 pointer-events-none">
          <Extensions />
        </div>
      </Show>

      <Show when={mode() === 'find'}>
        <div class="fixed inset-0 pointer-events-none">
          <FindBar openCount={findOpenCount()} />
        </div>
      </Show>

      <Show when={mode() === 'history'}>
        <div class="fixed inset-0 pointer-events-auto z-50">
          <History />
        </div>
      </Show>

      <Show when={mode() === 'auth' && authRequest()} keyed>
        {(request) => (
          <div class="fixed inset-0 pointer-events-none">
            <AuthPrompt request={request} />
          </div>
        )}
      </Show>
    </div>
  );
}
