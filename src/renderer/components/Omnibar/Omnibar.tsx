import { createSignal, onMount, onCleanup, createEffect, For, Show, createMemo } from 'solid-js';
import { Search, Clock, ArrowUpRight } from 'lucide-solid';
import Fuse from 'fuse.js';
import './Omnibar.css';

interface HistoryEntry {
  id: string;
  url: string;
  title: string;
  visitTime: number;
  visitCount: number;
}

interface Suggestion {
  type: 'history' | 'search';
  title: string;
  url: string;
  matchIndices?: { title?: ReadonlyArray<[number, number]>; url?: ReadonlyArray<[number, number]> };
}

export function Omnibar(props: { initialUrl?: string, intent?: 'new-tab' | 'current-tab' }) {
  const [inputUrl, setInputUrl] = createSignal(props.initialUrl || '');
  const [suggestions, setSuggestions] = createSignal<Suggestion[]>([]);
  const [selectedIndex, setSelectedIndex] = createSignal(-1);
  const [historyEntries, setHistoryEntries] = createSignal<HistoryEntry[]>([]);
  const [searchUrlTemplate, setSearchUrlTemplate] = createSignal('https://www.google.com/search?q=%s');
  let inputRef: HTMLInputElement | undefined;
  let listRef: HTMLUListElement | undefined;

  // Load history for suggestions
  onMount(() => {
    createEffect(() => {
      const url = props.initialUrl || '';
      setInputUrl(url);
      
      if (inputRef) {
        setTimeout(() => {
          inputRef?.focus();
          if (url) {
            inputRef?.select();
          }
        }, 0);
      }
    });

    // Fetch history entries for autocomplete
    if (window.browserAPI?.historyGetAll) {
      window.browserAPI.historyGetAll().then((entries) => {
        setHistoryEntries(entries);
      });
    }

    // Fetch configured search engine URL template
    if (window.browserAPI?.getSearchUrlTemplate) {
      window.browserAPI.getSearchUrlTemplate().then((url) => {
        if (url) setSearchUrlTemplate(url);
      });
    }
  });

  // Fuse instance for fuzzy matching history
  const fuse = createMemo(() => {
    return new Fuse(historyEntries(), {
      keys: [
        { name: 'title', weight: 0.6 },
        { name: 'url', weight: 0.4 },
      ],
      threshold: 0.4,
      includeMatches: true,
      minMatchCharLength: 1,
    });
  });

  // Compute suggestions reactively
  createEffect(() => {
    const query = inputUrl().trim();
    if (!query) {
      setSuggestions([]);
      setSelectedIndex(-1);
      return;
    }

    const results = fuse().search(query, { limit: 8 });
    
    // Deduplicate by URL
    const seen = new Set<string>();
    const historySuggestions: Suggestion[] = [];
    for (const r of results) {
      if (seen.has(r.item.url)) continue;
      seen.add(r.item.url);
      const matchInfo: Suggestion['matchIndices'] = {};
      for (const m of r.matches || []) {
        if (m.key === 'title') matchInfo.title = m.indices as ReadonlyArray<[number, number]>;
        if (m.key === 'url') matchInfo.url = m.indices as ReadonlyArray<[number, number]>;
      }
      historySuggestions.push({
        type: 'history',
        title: r.item.title,
        url: r.item.url,
        matchIndices: matchInfo,
      });
    }

    // Always add a "search" suggestion at the end
    const allSuggestions: Suggestion[] = [
      ...historySuggestions,
      { type: 'search', title: `Search "${query}"`, url: query },
    ];

    setSuggestions(allSuggestions);
    setSelectedIndex(historySuggestions.length > 0 ? 0 : allSuggestions.length - 1);
  });

  // Scroll selected into view
  createEffect(() => {
    const idx = selectedIndex();
    if (listRef && listRef.children[idx]) {
      (listRef.children[idx] as HTMLElement).scrollIntoView({ block: 'nearest' });
    }
  });

  const resolveUrl = (val: string): string => {
    if (/^https?:\/\//i.test(val) || /^file:\/\//i.test(val)) return val;
    if (val.startsWith('browser://')) return val;
    if (val.includes(' ')) return searchUrlTemplate().replace('%s', encodeURIComponent(val));
    if (val.startsWith('localhost') || /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/.test(val)) return `http://${val}`;
    if (val.includes('.')) return `https://${val}`;
    return searchUrlTemplate().replace('%s', encodeURIComponent(val));
  };

  const submit = (url: string, isHistoryUrl: boolean = false) => {
    if (!url || !window.browserAPI) return;
    const finalUrl = isHistoryUrl ? url : resolveUrl(url);
    if (props.intent === 'current-tab') {
      window.browserAPI.navigateActiveTab(finalUrl);
    } else {
      window.browserAPI.openUrl(finalUrl);
    }
    setInputUrl('');
    setSuggestions([]);
  };

  onMount(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const sugs = suggestions();
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => Math.min(prev + 1, sugs.length - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) => Math.max(prev - 1, -1));
      } else if (e.key === 'Tab' && sugs.length > 0) {
        e.preventDefault();
        // Autocomplete from selected suggestion
        const idx = selectedIndex();
        if (idx >= 0 && idx < sugs.length && sugs[idx].type === 'history') {
          setInputUrl(sugs[idx].url);
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const idx = selectedIndex();
        if (idx >= 0 && idx < sugs.length) {
          const sug = sugs[idx];
          if (sug.type === 'history') {
            submit(sug.url, true);
          } else {
            submit(inputUrl());
          }
        } else {
          submit(inputUrl());
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    onCleanup(() => window.removeEventListener('keydown', handleKeyDown));
  });

  /** Render text with highlighted match portions */
  const HighlightedText = (props: { text: string; indices?: ReadonlyArray<[number, number]> }) => {
    if (!props.indices || props.indices.length === 0) return <>{props.text}</>;
    const parts: Array<string | { match: string }> = [];
    let lastEnd = 0;
    for (const [start, end] of props.indices) {
      if (start > lastEnd) parts.push(props.text.slice(lastEnd, start));
      parts.push({ match: props.text.slice(start, end + 1) });
      lastEnd = end + 1;
    }
    if (lastEnd < props.text.length) parts.push(props.text.slice(lastEnd));
    return (
      <>
        <For each={parts}>
          {(part) =>
            typeof part === 'string' ? part : <mark>{part.match}</mark>
          }
        </For>
      </>
    );
  };

  return (
    <div class="Omnibar" onClick={(e) => e.stopPropagation()}>
      <div class="Omnibar__container">
        <Search class="Omnibar__icon" size={20} />
        <input
          ref={inputRef}
          type="text"
          class="Omnibar__input"
          placeholder="Search or type a URL..."
          value={inputUrl()}
          onInput={(e) => setInputUrl(e.currentTarget.value)}
        />
      </div>

      <Show when={suggestions().length > 0}>
        <ul class="Omnibar__suggestions" ref={listRef}>
          <For each={suggestions()}>
            {(sug, index) => (
              <li
                class={`Omnibar__suggestion ${index() === selectedIndex() ? '--selected' : ''}`}
                onMouseEnter={() => setSelectedIndex(index())}
                onClick={() => {
                  if (sug.type === 'history') submit(sug.url, true);
                  else submit(inputUrl());
                }}
              >
                <div class="Omnibar__suggestion-icon">
                  {sug.type === 'history' ? <Clock size={14} /> : <Search size={14} />}
                </div>
                <div class="Omnibar__suggestion-body">
                  <span class="Omnibar__suggestion-title">
                    <HighlightedText text={sug.title} indices={sug.matchIndices?.title} />
                  </span>
                  <Show when={sug.type === 'history'}>
                    <span class="Omnibar__suggestion-url">
                      <HighlightedText text={sug.url} indices={sug.matchIndices?.url} />
                    </span>
                  </Show>
                </div>
                <Show when={sug.type === 'history'}>
                  <ArrowUpRight class="Omnibar__suggestion-go" size={14} />
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}
