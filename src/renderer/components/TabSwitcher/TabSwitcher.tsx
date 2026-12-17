import { Search, Globe, X, Volume2, VolumeX } from 'lucide-solid';
import { createSignal, onMount, onCleanup, createEffect, on, Show } from 'solid-js';
import Fuse from 'fuse.js';
import type { TabInfo } from '@/preload/preload-ui';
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

export interface TabSwitcherProps {
  tabs: Tab[];
  intent?: 'search' | 'navigate';
}

export function TabSwitcher(props: TabSwitcherProps) {
  const [searchQuery, setSearchQuery] = createSignal('');
  const [selectedIndex, setSelectedIndex] = createSignal(0);
  const [currentIntent, setCurrentIntent] = createSignal(props.intent || 'search');
  let inputRef: HTMLInputElement | undefined;
  let listRef: HTMLUListElement | undefined;

  // Tracks the intent only: a tab list update must not wipe the query.
  createEffect(on(() => props.intent || 'search', (intent) => {
    setCurrentIntent(intent);
    // Reset selection and query whenever intent changes (e.g. Cmd+E pressed
    // while navigate mode is already open — tabs list and ordering both change)
    setSearchQuery('');
    setSelectedIndex(intent === 'navigate' && props.tabs.length > 1 ? 1 : 0);
    // Focus the search input when switching to search mode
    if (intent === 'search') inputRef?.focus();
  }));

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
          placeholder="Search open tabs..."
          value={searchQuery()}
          onInput={(e) => {
             setSearchQuery(e.currentTarget.value);
             setSelectedIndex(0); // Reset selection on search change
          }}
        />
      </div>
      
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
            <div class="TabSwitcher__item-icon">
                <Favicon src={tab.favicon} />
            </div>
            <div class="TabSwitcher__item-content">
              <span class="TabSwitcher__item-title">{tab.title || tab.url}</span>
              <span class="TabSwitcher__item-url">{tab.url}</span>
            </div>
            <div class="TabSwitcher__item-actions">
              {/* mousedown default would move focus off the search input */}
              <button
                type="button"
                class={`TabSwitcher__item-action ${tab.audible || tab.muted ? '--shown' : ''} ${tab.muted ? '--muted' : ''}`}
                title={tab.muted ? 'Unmute tab' : 'Mute tab'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleMute(tab.id);
                }}
              >
                {tab.muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
              </button>
              <button
                type="button"
                class="TabSwitcher__item-action"
                title="Close tab"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(tab.id);
                }}
              >
                <X size={14} />
              </button>
            </div>
          </li>
        ))}
        {filteredTabs().length === 0 && (
          <div class="TabSwitcher__empty">No tabs found</div>
        )}
      </ul>
    </div>
  );
}
