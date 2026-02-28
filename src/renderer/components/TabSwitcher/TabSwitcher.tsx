import { createSignal, onMount, onCleanup, createEffect } from 'solid-js';
import { Search, Globe, File } from 'lucide-solid';
import Fuse from 'fuse.js';
import './TabSwitcher.css';

export interface Tab {
  id: string;
  title: string;
  url: string;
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

  createEffect(() => {
    const intent = props.intent || 'search';
    setCurrentIntent(intent);
    // Reset selection and query whenever intent changes (e.g. Cmd+E pressed
    // while navigate mode is already open — tabs list and ordering both change)
    setSearchQuery('');
    setSelectedIndex(intent === 'navigate' && props.tabs.length > 1 ? 1 : 0);
    // Focus the search input when switching to search mode
    if (intent === 'search') inputRef?.focus();
  });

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

  const fuseOptions = {
    keys: ['title', 'url'],
    threshold: 0.3, // Fuzzy match
  };

  const filteredTabs = () => {
    const q = searchQuery().trim();
    if (!q) return props.tabs;
    const fuse = new Fuse(props.tabs, fuseOptions);
    return fuse.search(q).map(result => result.item);
  };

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
          >
            <div class="TabSwitcher__item-icon">
                {/* Fallback to Globe if we don't extract favicons yet */}
                <Globe size={16} />
            </div>
            <div class="TabSwitcher__item-content">
              <span class="TabSwitcher__item-title">{tab.title || tab.url}</span>
              <span class="TabSwitcher__item-url">{tab.url}</span>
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
