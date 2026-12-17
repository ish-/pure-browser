import { createSignal, onMount, onCleanup, createEffect, on, Show, type JSX } from 'solid-js';
import { Search, Globe, X, Volume2, VolumeX, Bot } from 'lucide-solid';
import Fuse from 'fuse.js';
import type { TabInfo } from '@/preload/preload-ui';
import { QuickOpenList, quickOpenPrefix, QUICK_OPEN_PLACEHOLDERS } from '@/renderer/components/QuickOpen/QuickOpen';
import './TabSwitcher.css';

export type Tab = TabInfo;

const fuseOptions = {
  keys: ['title', 'url'],
  threshold: 0.3, // Fuzzy match
};

function filterTabs(tabs: Tab[], query: string): Tab[] {
  const q = query.trim();
  if (!q) return tabs;
  return new Fuse(tabs, fuseOptions).search(q).map(result => result.item);
}

/** The page's icon (a data URL from src/main/favicon.ts), or a globe without one or if it fails to decode. */
function Favicon(props: { src?: string }) {
  const [failed, setFailed] = createSignal(false);
  createEffect(on(() => props.src, () => setFailed(false), { defer: true }));
  return (
    <Show when={props.src && !failed()} fallback={<Globe size={16} />}>
      <img class="TabSwitcher__item-favicon" src={props.src} alt="" onError={() => setFailed(true)} />
    </Show>
  );
}

/**
 * A row button (mute, close). Ctrl+click runs it too: macOS turns Ctrl+click into a
 * right click (a `contextmenu`, no `click`), and Ctrl is held down for as long as the
 * Ctrl+Tab list is open. Without this the row's own contextmenu handler switches to the tab.
 */
function RowAction(props: { title: string; class?: string; run: () => void; children: JSX.Element }) {
  return (
    <button
      type="button"
      class={`TabSwitcher__item-action ${props.class ?? ''}`}
      title={props.title}
      // mousedown default would move focus off the search input
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        props.run();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.ctrlKey) props.run();
      }}
    >
      {props.children}
    </button>
  );
}

export interface TabSwitcherProps {
  tabs: Tab[];
  intent?: 'search' | 'navigate';
  /** Text the box opens with: `>` for the command palette, `@` for Go to Heading (see QuickOpen). */
  query?: string;
  /** Bumped by App on every open, so a hotkey pressed while the box is open resets it. */
  openCount?: number;
}

export function TabSwitcher(props: TabSwitcherProps) {
  const [searchQuery, setSearchQuery] = createSignal('');
  const [selectedIndex, setSelectedIndex] = createSignal(0);
  const [currentIntent, setCurrentIntent] = createSignal(props.intent || 'search');
  let inputRef: HTMLInputElement | undefined;
  let listRef: HTMLUListElement | undefined;

  /** A leading `>`, `@`, `#` or `?` swaps the tab list for another list (QuickOpen). */
  const prefix = () => (currentIntent() === 'search' ? quickOpenPrefix(searchQuery()) : null);

  // Tracks opening only: a tab list update must not wipe the query.
  createEffect(on([() => props.intent || 'search', () => props.openCount] as const, ([intent]) => {
    setCurrentIntent(intent);
    // Reset selection and query on every open, e.g. Cmd+E pressed while navigate
    // mode is already open (tabs list and ordering both change), or Cmd+Shift+P while Cmd+P is.
    setSearchQuery(intent === 'search' ? props.query ?? '' : '');
    setSelectedIndex(intent === 'navigate' && props.tabs.length > 1 ? 1 : 0);
    // Focus the search input when switching to search mode
    if (intent === 'search') inputRef?.focus();
  }));

  /** Used by the `?` list to switch to another list. */
  const setQuery = (query: string) => {
    setSearchQuery(query);
    setSelectedIndex(0);
    inputRef?.focus();
  };

  // The list changed while open (a tab closed from here, a title or audio update):
  // keep the same tab selected, or, if it is gone, the row that took its place.
  createEffect(on(() => props.tabs, (tabs, prevTabs) => {
    if (!prevTabs) return;
    const index = selectedIndex();
    const selectedId = filterTabs(prevTabs, searchQuery())[index]?.id;
    const list = filterTabs(tabs, searchQuery());
    const kept = list.findIndex(t => t.id === selectedId);
    setSelectedIndex(kept !== -1 ? kept : Math.max(0, Math.min(index, list.length - 1)));
  }, { defer: true }));

  const closeTab = (tabId: string) => window.browserAPI?.closeTab(tabId);
  const toggleMute = (tabId: string) => window.browserAPI?.toggleTabMute(tabId);

  onMount(() => {
    inputRef?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (prefix()) return; // the QuickOpen list handles its own keys
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => Math.min(prev + 1, filteredTabs().length - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) => Math.max(prev - 1, 0));
      } else if (['/', '?', '`', '§'].includes(e.key)) {
        // Persist switcher and focus search on /, ?, `, or §
        if (currentIntent() === 'navigate') {
          e.preventDefault();
          setCurrentIntent('search');
          inputRef?.focus();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (filteredTabs().length === 0 && searchQuery().trim() !== '') {
          if (window.browserAPI) {
            window.browserAPI.openUrl(searchQuery().trim());
          }
        } else {
          const selectedTab = filteredTabs()[selectedIndex()];
          if (selectedTab && window.browserAPI) {
            window.browserAPI.switchTab(selectedTab.id);
          }
        }
      }
    };

    const handleTabSwitchNext = () => {
      setSelectedIndex((prev) => {
        const next = Math.min(prev + 1, filteredTabs().length - 1);
        if (prev === filteredTabs().length - 1) return 0; // Wrap around
        return next;
      });
    };

    const handleTabSwitchPrev = () => {
      setSelectedIndex((prev) => {
        const next = Math.max(prev - 1, 0);
        if (prev === 0) return filteredTabs().length - 1; // Wrap around
        return next;
      });
    };

    const handleTabSwitchSelect = () => {
      const selectedTab = filteredTabs()[selectedIndex()];
      if (selectedTab && window.browserAPI) {
        window.browserAPI.switchTab(selectedTab.id);
      }
    };

    if (window.browserAPI && window.browserAPI.onTabSwitcherAction) {
      window.browserAPI.onTabSwitcherAction((action) => {
        // Ctrl+Tab over another list goes back to the tabs.
        if (prefix()) setSearchQuery('');
        if (action === 'next') {
          setCurrentIntent('navigate');
          handleTabSwitchNext();
        } else if (action === 'prev') {
          setCurrentIntent('navigate');
          handleTabSwitchPrev();
        } else if (action === 'select') {
          handleTabSwitchSelect();
        }
      });
    }

    const handleKeyUp = (e: KeyboardEvent) => {
      if (currentIntent() === 'navigate' && e.key === 'Control') {
        e.preventDefault();
        handleTabSwitchSelect();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    onCleanup(() => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    });
  });

  const filteredTabs = () => filterTabs(props.tabs, searchQuery());

  // Scroll active item into view
  createEffect(() => {
    const sIndex = selectedIndex();
    if (listRef && listRef.children[sIndex]) {
      (listRef.children[sIndex] as HTMLElement).scrollIntoView({
        block: 'nearest',
      });
    }
  });


  return (
    <div class="TabSwitcher" onClick={(e) => e.stopPropagation()}>
      <div class="TabSwitcher__header">
        <Search class="TabSwitcher__icon" size={20} />
        <input
          ref={inputRef}
          type="text"
          class="TabSwitcher__input"
          placeholder={prefix() ? QUICK_OPEN_PLACEHOLDERS[prefix()!] : 'Search open tabs   > commands   @ headings   # history'}
          spellcheck={false}
          value={searchQuery()}
          onInput={(e) => {
             const value = e.currentTarget.value;
             // Typing a prefix in the Ctrl+Tab list turns it into the search box first.
             if (currentIntent() === 'navigate' && quickOpenPrefix(value)) setCurrentIntent('search');
             setSearchQuery(value);
             setSelectedIndex(0); // Reset selection on search change
          }}
        />
      </div>

      <Show when={prefix()} fallback={
      <ul class="TabSwitcher__list" ref={listRef}>
        {filteredTabs().map((tab, index) => (
          <li
            class={`TabSwitcher__item ${index === selectedIndex() ? '--selected' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              if (window.browserAPI) window.browserAPI.switchTab(tab.id);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (window.browserAPI) window.browserAPI.switchTab(tab.id);
            }}
            onAuxClick={(e) => {
              // Middle click closes, as on a tab strip
              if (e.button !== 1) return;
              e.preventDefault();
              e.stopPropagation();
              closeTab(tab.id);
            }}
          >
            <div
              class={`TabSwitcher__item-icon ${tab.agent ? `--agent-${tab.agent}` : ''}`}
              title={tab.agent === 'on' ? 'Shared with agents' : tab.agent === 'paused' ? 'Shared with agents, paused: this site is not allowed' : undefined}
            >
                <Show when={tab.agent} fallback={<Favicon src={tab.favicon} />}>
                  <Bot size={16} />
                </Show>
            </div>
            <div class="TabSwitcher__item-content">
              <span class="TabSwitcher__item-title">{tab.title || tab.url}</span>
              <span class="TabSwitcher__item-url">{tab.url}</span>
            </div>
            <div class="TabSwitcher__item-actions">
              <RowAction
                class={`${tab.audible || tab.muted ? '--shown' : ''} ${tab.muted ? '--muted' : ''}`}
                title={tab.muted ? 'Unmute tab' : 'Mute tab'}
                run={() => toggleMute(tab.id)}
              >
                {tab.muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
              </RowAction>
              <RowAction title="Close tab" run={() => closeTab(tab.id)}>
                <X size={14} />
              </RowAction>
            </div>
          </li>
        ))}
        {filteredTabs().length === 0 && (
          <div class="TabSwitcher__empty">No tabs found</div>
        )}
      </ul>
      }>
        <QuickOpenList query={searchQuery()} setQuery={setQuery} />
      </Show>
    </div>
  );
}
