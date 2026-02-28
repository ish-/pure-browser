import { createSignal, onMount, createEffect, createMemo, For, Show } from 'solid-js';
import { Search, Trash2, Clock, Globe } from 'lucide-solid';
import Fuse, { type FuseResult } from 'fuse.js';
import './History.css';

interface HistoryEntry {
  id: string;
  url: string;
  title: string;
  visitTime: number;
  visitCount: number;
}

interface DateGroup {
  label: string;
  date: string; // YYYY-MM-DD
  entries: HistoryEntry[];
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function getDateLabel(dateStr: string): string {
  const today = new Date();
  const date = new Date(dateStr + 'T00:00:00');
  const diffDays = Math.floor((today.setHours(0, 0, 0, 0) - date.getTime()) / 86400000);

  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return date.toLocaleDateString([], { weekday: 'long' });
  if (diffDays < 30) return `${Math.floor(diffDays / 7)} week${Math.floor(diffDays / 7) > 1 ? 's' : ''} ago`;
  return date.toLocaleDateString([], { year: 'numeric', month: 'long', day: 'numeric' });
}

function groupByDate(entries: HistoryEntry[]): DateGroup[] {
  const map = new Map<string, HistoryEntry[]>();
  for (const entry of entries) {
    const d = new Date(entry.visitTime);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(entry);
  }
  // Sort groups newest-first
  return Array.from(map.entries())
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([date, entries]) => ({
      label: getDateLabel(date),
      date,
      entries: entries.sort((a, b) => b.visitTime - a.visitTime),
    }));
}

/** Highlight matching portions of text */
function highlightMatch(text: string, indices: ReadonlyArray<[number, number]> | undefined) {
  if (!indices || indices.length === 0) return text;
  const parts: (string | { match: string })[] = [];
  let lastEnd = 0;
  for (const [start, end] of indices) {
    if (start > lastEnd) parts.push(text.slice(lastEnd, start));
    parts.push({ match: text.slice(start, end + 1) });
    lastEnd = end + 1;
  }
  if (lastEnd < text.length) parts.push(text.slice(lastEnd));
  return parts;
}

export function History() {
  const [allEntries, setAllEntries] = createSignal<HistoryEntry[]>([]);
  const [searchQuery, setSearchQuery] = createSignal('');
  const [selected, setSelected] = createSignal<Set<string>>(new Set());
  const [fuseResults, setFuseResults] = createSignal<FuseResult<HistoryEntry>[]>([]);
  let inputRef: HTMLInputElement | undefined;
  let contentRef: HTMLDivElement | undefined;

  // Load history on mount
  const loadHistory = async () => {
    if (!window.browserAPI) return;
    const entries = await window.browserAPI.historyGetAll();
    setAllEntries(entries);
  };

  onMount(() => {
    loadHistory();
    // Focus search input
    setTimeout(() => inputRef?.focus(), 50);
  });

  // Fuse.js instance for fuzzy search
  const fuse = createMemo(() => {
    return new Fuse(allEntries(), {
      keys: [
        { name: 'title', weight: 0.7 },
        { name: 'url', weight: 0.3 },
      ],
      threshold: 0.4,
      includeMatches: true,
      minMatchCharLength: 1,
    });
  });

  // Filtered entries
  createEffect(() => {
    const q = searchQuery().trim();
    if (!q) {
      setFuseResults([]);
      return;
    }
    const results = fuse().search(q, { limit: 500 });
    setFuseResults(results);
  });

  const displayEntries = createMemo(() => {
    const q = searchQuery().trim();
    if (!q) return allEntries();
    return fuseResults().map((r) => r.item);
  });

  const groups = createMemo(() => groupByDate(displayEntries()));

  // Match highlights map: entryId -> { title: indices, url: indices }
  const matchMap = createMemo(() => {
    const map = new Map<string, { title?: ReadonlyArray<[number, number]>; url?: ReadonlyArray<[number, number]> }>();
    for (const r of fuseResults()) {
      const info: { title?: ReadonlyArray<[number, number]>; url?: ReadonlyArray<[number, number]> } = {};
      for (const m of r.matches || []) {
        if (m.key === 'title') info.title = m.indices as ReadonlyArray<[number, number]>;
        if (m.key === 'url') info.url = m.indices as ReadonlyArray<[number, number]>;
      }
      map.set(r.item.id, info);
    }
    return map;
  });

  // Selection helpers
  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    const all = displayEntries();
    if (selected().size === all.length) {
      setSelected(new Set<string>());
    } else {
      setSelected(new Set<string>(all.map((e) => e.id)));
    }
  };

  const allSelected = createMemo(() => {
    const all = displayEntries();
    return all.length > 0 && selected().size === all.length;
  });

  const someSelected = createMemo(() => selected().size > 0);

  const deleteSelected = async () => {
    const ids = Array.from(selected());
    if (ids.length === 0) return;
    window.browserAPI?.historyDelete(ids);
    setSelected(new Set<string>());
    // Reload
    await loadHistory();
  };

  const clearAllHistory = async () => {
    window.browserAPI?.historyClear();
    setSelected(new Set<string>());
    setAllEntries([]);
  };

  const openEntry = (url: string) => {
    window.browserAPI?.openUrl(url);
  };

  // Render highlighted text
  const HighlightedText = (props: { text: string; indices?: ReadonlyArray<[number, number]> }) => {
    const parts = createMemo(() => highlightMatch(props.text, props.indices));
    return (
      <span>
        {typeof parts() === 'string' ? (
          parts() as string
        ) : (
          <For each={parts() as (string | { match: string })[]}>
            {(part) =>
              typeof part === 'string' ? part : <mark>{part.match}</mark>
            }
          </For>
        )}
      </span>
    );
  };

  return (
    <div class="History">
      {/* Header */}
      <div class="History__header">
        <h1 class="History__title">History</h1>

        <div class="History__search-wrap">
          <Search class="History__search-icon" size={16} />
          <input
            ref={inputRef}
            type="text"
            class="History__search-input"
            placeholder="Search history..."
            value={searchQuery()}
            onInput={(e) => {
              setSearchQuery(e.currentTarget.value);
              setSelected(new Set<string>());
            }}
          />
        </div>

        <div class="History__actions">
          <Show when={someSelected()}>
            <button class="History__btn History__btn--danger" onClick={deleteSelected}>
              <span class="flex items-center gap-1">
                <Trash2 size={12} />
                Delete {selected().size}
              </span>
            </button>
          </Show>
          <button class="History__btn History__btn--clear" onClick={clearAllHistory}>
            Clear all
          </button>
        </div>
      </div>

      {/* Content */}
      <div class="History__content" ref={contentRef}>
        <Show
          when={displayEntries().length > 0}
          fallback={
            <div class="History__empty">
              <Clock class="History__empty-icon" size={48} />
              <span class="History__empty-text">
                {searchQuery().trim() ? 'No matching history found' : 'No browsing history yet'}
              </span>
            </div>
          }
        >
          {/* Global select-all */}
          <div class="History__select-all" onClick={toggleSelectAll}>
            <input
              type="checkbox"
              class="History__checkbox"
              checked={allSelected()}
              onClick={(e) => e.stopPropagation()}
              onChange={toggleSelectAll}
            />
            <span class="History__select-all-label">
              Select all ({displayEntries().length} items)
            </span>
          </div>

          <For each={groups()}>
            {(group) => (
              <div class="History__date-group">
                <div class="History__date-header">
                  <span class="History__date-label">{group.label}</span>
                  <div class="History__date-line" />
                </div>

                <For each={group.entries}>
                  {(entry) => {
                    const matches = () => matchMap().get(entry.id);
                    return (
                      <div
                        class={`History__entry ${selected().has(entry.id) ? '--selected' : ''}`}
                        onClick={() => toggleSelect(entry.id)}
                      >
                        <input
                          type="checkbox"
                          class="History__checkbox"
                          checked={selected().has(entry.id)}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => toggleSelect(entry.id)}
                        />
                        <div class="History__favicon">
                          <Globe size={14} />
                        </div>
                        <div class="History__entry-body">
                          <span class="History__entry-title">
                            <HighlightedText
                              text={entry.title || entry.url}
                              indices={matches()?.title}
                            />
                          </span>
                          <span class="History__entry-url">
                            <HighlightedText
                              text={entry.url}
                              indices={matches()?.url}
                            />
                          </span>
                        </div>
                        <span class="History__entry-time">{formatTime(entry.visitTime)}</span>
                        <span
                          class="History__entry-open"
                          onClick={(e) => {
                            e.stopPropagation();
                            openEntry(entry.url);
                          }}
                        >
                          Open
                        </span>
                      </div>
                    );
                  }}
                </For>
              </div>
            )}
          </For>
        </Show>
      </div>

      {/* Footer */}
      <div class="History__footer">
        <span>{displayEntries().length} entries</span>
        <span>⌘Y to toggle • Esc to close</span>
      </div>
    </div>
  );
}
