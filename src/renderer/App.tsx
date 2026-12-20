import { batch, createSignal, onMount, onCleanup, Show } from 'solid-js';
import type { UiMode, AuthPromptInfo, PageFrame } from '../preload/preload-ui';
import { Omnibar } from './components/Omnibar/Omnibar';
import { TabSwitcher, Tab } from './components/TabSwitcher/TabSwitcher';
import { History } from './components/History/History';
import { Extensions } from './components/Extensions/Extensions';
import { FindBar } from './components/FindBar/FindBar';
import { AuthPrompt } from './components/AuthPrompt/AuthPrompt';
import { TaskManager } from './components/TaskManager/TaskManager';
import { pageAddress } from '@/renderer/search/pageAddress';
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
  /** The modifiers still down from the hotkey that opened the switcher (⌘ after ⌘P): held on, it shows the tabs' numbers. */
  const [tabSwitcherHeldKeys, setTabSwitcherHeldKeys] = createSignal<string[]>([]);
  const [tabs, setTabs] = createSignal<Tab[]>([]);
  /** Bumped on every Cmd+F so an already open find bar refocuses. */
  const [findOpenCount, setFindOpenCount] = createSignal(0);
  /** Settings overlayBackdropType / Color / Opacity / Ms: the shade behind the dialogs (the blur is main's, TabManager.syncOverlayBlur). */
  const [backdrop, setBackdrop] = createSignal({ type: 'shade', color: '#000000', opacity: 30, ms: 150 });
  /** The page inside the border (pageBorder.ts): the shade covers it, not the border. */
  const [pageFrame, setPageFrame] = createSignal<PageFrame>({ inset: 0, radius: 0 });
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
            setTabSwitcherHeldKeys(Array.isArray(payload?.heldKeys) ? payload.heldKeys : []);
            setTabSwitcherOpenCount((c) => c + 1);
          });
        }
        setMode(newMode);
        if (newMode === 'omnibar' && payload) {
          if (typeof payload.url === 'string') {
            // A local file as its path (~/…), which the omnibar takes back.
            setOmnibarInitialUrl(pageAddress(payload.url));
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
      window.browserAPI.onPageFrame(setPageFrame);
      window.browserAPI.onTabsUpdated((newTabs: Tab[]) => {
        setTabs(newTabs);
      });
      const applyBackdrop = (key: string, value: any) => {
        if (key === 'overlayBackdropType' && typeof value === 'string') setBackdrop((b) => ({ ...b, type: value }));
        if (key === 'overlayBackdropColor' && typeof value === 'string') setBackdrop((b) => ({ ...b, color: value }));
        if (key === 'overlayBackdropOpacity' && typeof value === 'number') setBackdrop((b) => ({ ...b, opacity: value }));
        if (key === 'overlayBackdropMs' && typeof value === 'number') setBackdrop((b) => ({ ...b, ms: value }));
      };
      window.browserAPI.settingsGet().then((s) => {
        for (const key of ['overlayBackdropType', 'overlayBackdropColor', 'overlayBackdropOpacity', 'overlayBackdropMs']) applyBackdrop(key, s[key]);
      });
      window.browserAPI.onSettingChanged(applyBackdrop);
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
      {/* Behind every dialog but the find bar, which must leave the page readable. Over the page
          only, as the blur is: the border and the title bar keep their colour. It fades in when
          the overlay opens and stays while it moves from one dialog to another. Clicks go through
          it to .App, which hides the overlay, on the border too. */}
      <Show when={mode() !== 'hidden' && mode() !== 'find' && (backdrop().type === 'shade' || backdrop().type === 'both')}>
        <div
          class="App__backdrop"
          style={{
            'background-color': backdrop().color,
            opacity: Math.min(100, Math.max(0, backdrop().opacity)) / 100,
            'animation-duration': `${Math.max(0, backdrop().ms)}ms`,
            inset: `${pageFrame().inset}px`,
            'border-radius': `${pageFrame().radius}px`,
          }}
        />
      </Show>
      <Show when={mode() === 'omnibar'}>
        <div class="fixed inset-0 pointer-events-none">
          <Omnibar initialUrl={omnibarInitialUrl()} intent={omnibarIntent()} />
        </div>
      </Show>
      
      <Show when={mode() === 'tab-switcher'}>
        <div class="fixed inset-0 pointer-events-none">
          <TabSwitcher tabs={tabs()} intent={tabSwitcherIntent()} query={tabSwitcherQuery()} openCount={tabSwitcherOpenCount()} heldKeys={tabSwitcherHeldKeys()} />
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

      <Show when={mode() === 'tasks'}>
        <div class="fixed inset-0 pointer-events-none">
          <TaskManager />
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
