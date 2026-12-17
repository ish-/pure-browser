import { createSignal, createMemo, createEffect, on, onMount, onCleanup, For, Show, Switch, Match, JSX } from 'solid-js';
import { ChevronRight, Clock, Hash, Puzzle } from 'lucide-solid';
import Fuse from 'fuse.js';
import type { HistoryEntry, OutlineResult } from '@/preload/preload-ui';
import { CommandId, commandSpec, commandAccelerator, paletteCommands } from '@/shared/commands';
import { formatAccelerator, isMac } from '@/renderer/components/Hotkeys/hotkeyGroups';
import { PARTITION, runExtensionAction } from '@/renderer/components/Extensions/extensionActions';
import './QuickOpen.css';

/**
 * The other lists of the Cmd+P box, picked by the first character typed, as in
 * VS Code's Quick Open: `>` commands, `@` headings of the page, `#` history, `?`
 * this list of prefixes. Without a prefix the box lists tabs (TabSwitcher itself).
 * Cmd+Shift+P and Cmd+Shift+O open the box with `>` and `@` already typed.
 */

export const QUICK_OPEN_PREFIXES = ['>', '@', '#', '?'] as const;
export type QuickOpenPrefix = (typeof QUICK_OPEN_PREFIXES)[number];

export function quickOpenPrefix(query: string): QuickOpenPrefix | null {
  const c = query.charAt(0);
  return (QUICK_OPEN_PREFIXES as readonly string[]).includes(c) ? (c as QuickOpenPrefix) : null;
}

export const QUICK_OPEN_PLACEHOLDERS: Record<QuickOpenPrefix, string> = {
  '>': 'Run a command',
  '@': 'Go to a heading in this page',
  '#': 'Search history',
  '?': 'What to search',
};

const MOD = isMac ? '⌘' : 'Ctrl+';
const ENTER = isMac ? '⏎' : 'Enter';

type Matches = ReadonlyArray<[number, number]>;

/**
 * Fuse's fuzzy match also reports stray letters ("P[a]ge: C[o]py [a]s"): keep only runs
 * at least as long as the query, up to 3 letters, so the highlight shows what matched.
 */
function significant(matches: Matches | undefined, query: string): Matches | undefined {
  const min = Math.min(3, Math.max(1, query.length));
  return matches?.filter(([start, end]) => end - start + 1 >= min);
}

interface QuickItem {
  key: string;
  label: string;
  /** Fuse match ranges in `label`, highlighted. */
  matches?: Matches;
  /** A second, muted line (a URL). */
  detail?: string;
  /** Shown in the icon box instead of `icon`: a short text such as H2. */
  badge?: string;
  icon?: JSX.Element;
  /** Indentation steps (heading levels). */
  indent?: number;
  /** Right-hand side: hotkeys, a setting's state. */
  hint?: JSX.Element;
}

function Highlighted(props: { text: string; matches?: Matches }) {
  const parts = () => {
    const out: Array<{ text: string; match: boolean }> = [];
    let last = 0;
    for (const [start, end] of props.matches ?? []) {
      if (start > last) out.push({ text: props.text.slice(last, start), match: false });
      out.push({ text: props.text.slice(start, end + 1), match: true });
      last = end + 1;
    }
    if (last < props.text.length) out.push({ text: props.text.slice(last), match: false });
    return out;
  };
  return <For each={parts()}>{(p) => (p.match ? <mark>{p.text}</mark> : p.text)}</For>;
}

function Keys(props: { accelerator: string }) {
  return (
    <span class="QuickOpen__keys">
      <For each={formatAccelerator(props.accelerator)}>{(key) => <kbd class="QuickOpen__key">{key}</kbd>}</For>
    </span>
  );
}

/**
 * A keyboard-driven list. The parent owns the selection, so that it can react to
 * moves (Go to Heading scrolls the page). Enter accepts, Cmd/Ctrl+Enter accepts
 * with the list's alternative action.
 */
function QuickPick(props: {
  items: QuickItem[];
  selected: number;
  onSelect: (index: number) => void;
  onAccept: (index: number, alt: boolean) => void;
  empty: string;
  footer?: JSX.Element;
}) {
  let listRef: HTMLUListElement | undefined;

  onMount(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const count = props.items.length;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (count) props.onSelect(Math.min(props.selected + 1, count - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (count) props.onSelect(Math.max(props.selected - 1, 0));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (props.selected < count) props.onAccept(props.selected, isMac ? e.metaKey : e.ctrlKey);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown));
  });

  createEffect(() => {
    const el = listRef?.children[props.selected] as HTMLElement | undefined;
    el?.scrollIntoView({ block: 'nearest' });
  });

  return (
    <>
      <ul class="QuickOpen__list" ref={listRef}>
        <For each={props.items}>
          {(item, i) => (
            <li
              class={`QuickOpen__item ${i() === props.selected ? '--selected' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                props.onAccept(i(), isMac ? e.metaKey : e.ctrlKey);
              }}
            >
              <div class="QuickOpen__item-icon" style={{ 'margin-left': `${(item.indent ?? 0) * 16}px` }}>
                {item.badge ?? item.icon}
              </div>
              <div class="QuickOpen__item-content">
                <span class="QuickOpen__item-label">
                  <Highlighted text={item.label} matches={item.matches} />
                </span>
                <Show when={item.detail}>
                  <span class="QuickOpen__item-detail">{item.detail}</span>
                </Show>
              </div>
              <Show when={item.hint}>
                <span class="QuickOpen__item-hint">{item.hint}</span>
              </Show>
            </li>
          )}
        </For>
        <Show when={props.items.length === 0}>
          <li class="QuickOpen__empty">{props.empty}</li>
        </Show>
      </ul>
      <Show when={props.footer}>
        <div class="QuickOpen__footer">{props.footer}</div>
      </Show>
    </>
  );
}

/* ────── > Commands ────── */

const RECENT_KEY = 'pure-browser.recent-commands';
const RECENT_MAX = 5;

function recentCommands(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function rememberCommand(key: string) {
  const next = [key, ...recentCommands().filter((k) => k !== key)].slice(0, RECENT_MAX);
  localStorage.setItem(RECENT_KEY, JSON.stringify(next));
}

interface PaletteEntry {
  key: string;
  label: string;
  accelerator?: string;
  /** For toggles: the setting whose state is shown. */
  setting?: string;
  extension?: boolean;
  run: () => void;
}

function CommandList(props: { filter: string; anchor: () => { x: number; y: number } }) {
  const [settings, setSettings] = createSignal<Record<string, any>>({});
  const [extensions, setExtensions] = createSignal<Array<{ id: string; name: string }>>([]);
  const [selected, setSelected] = createSignal(0);

  onMount(async () => {
    window.browserAPI.settingsGet().then(setSettings, () => {});
    const list = await window.browserAPI.extensionsList().catch(() => []);
    setExtensions(list.filter((e) => e.hasAction).map((e) => ({ id: e.id, name: e.name })));
  });

  const runExtension = async (id: string) => {
    const state = await window.browserAction?.getState(PARTITION).catch(() => undefined);
    runExtensionAction(id, state ?? { actions: [] }, props.anchor());
  };

  const entries = createMemo<PaletteEntry[]>(() => [
    ...paletteCommands(isMac).map((id: CommandId): PaletteEntry => {
      const spec = commandSpec(id);
      return {
        key: id,
        label: `${spec.category}: ${spec.title}`,
        accelerator: commandAccelerator(id, isMac),
        setting: spec.setting,
        run: () => window.browserAPI.runCommand(id),
      };
    }),
    ...extensions().map((ext): PaletteEntry => ({
      key: `extension:${ext.id}`,
      label: `Extension: ${ext.name}`,
      extension: true,
      run: () => void runExtension(ext.id),
    })),
  ]);

  const results = createMemo(() => {
    const all = entries();
    if (!props.filter) {
      // Recently run commands first, the rest in table order.
      const recent = recentCommands();
      const rank = (e: PaletteEntry) => {
        const i = recent.indexOf(e.key);
        return i === -1 ? recent.length : i;
      };
      return [...all].sort((a, b) => rank(a) - rank(b)).map((entry) => ({ entry, matches: undefined as Matches | undefined }));
    }
    return new Fuse(all, { keys: ['label'], threshold: 0.4, ignoreLocation: true, includeMatches: true })
      .search(props.filter)
      .map((r) => ({ entry: r.item, matches: significant(r.matches?.[0]?.indices, props.filter) }));
  });

  createEffect(on(() => props.filter, () => setSelected(0)));

  const items = () =>
    results().map(({ entry, matches }): QuickItem => ({
      key: entry.key,
      label: entry.label,
      matches,
      icon: entry.extension ? <Puzzle size={14} /> : <ChevronRight size={14} />,
      hint:
        entry.setting || entry.accelerator ? (
          <>
            <Show when={entry.setting}>
              <span class={`QuickOpen__state ${settings()[entry.setting!] ? '--on' : ''}`}>
                {settings()[entry.setting!] ? 'On' : 'Off'}
              </span>
            </Show>
            <Show when={entry.accelerator}>
              <Keys accelerator={entry.accelerator!} />
            </Show>
          </>
        ) : undefined,
    }));

  const accept = (i: number) => {
    const entry = results()[i]?.entry;
    if (!entry) return;
    rememberCommand(entry.key);
    entry.run();
  };

  return (
    <QuickPick
      items={items()}
      selected={selected()}
      onSelect={setSelected}
      onAccept={(i) => accept(i)}
      empty="No matching commands"
    />
  );
}

/* ────── @ Headings ────── */

function OutlineList(props: { filter: string }) {
  const [outline, setOutline] = createSignal<OutlineResult | null>(null);
  const [selected, setSelected] = createSignal(0);
  /** The page was scrolled by this list, so going back to the unfiltered list scrolls too. */
  let moved = false;

  onMount(async () => {
    setOutline(await window.browserAPI.outlineList());
  });
  // Typing away from `@` or closing the box: the page scrolls back. After Enter, main has
  // already ended the session and ignores this.
  onCleanup(() => window.browserAPI.outlineCancel());

  const minLevel = createMemo(() => Math.min(6, ...(outline()?.items.map((i) => i.level) ?? [])));

  const results = createMemo(() => {
    const all = (outline()?.items ?? []).map((item, index) => ({ item, index, matches: undefined as Matches | undefined }));
    if (!props.filter) return all;
    return new Fuse(all, { keys: ['item.text'], threshold: 0.3, ignoreLocation: true, includeMatches: true })
      .search(props.filter)
      .map((r) => ({ ...r.item, matches: significant(r.matches?.[0]?.indices, props.filter) }))
      .sort((a, b) => a.index - b.index); // document order reads like the page
  });

  const preview = (i: number) => {
    const r = results()[i];
    if (!r) return;
    moved = true;
    window.browserAPI.outlinePreview(r.index);
  };

  // A new list or filter: select the reader's section (no filter) or the first match (and show it).
  createEffect(on([outline, () => props.filter] as const, ([o, filter]) => {
    if (!o) return;
    if (filter) {
      setSelected(0);
      preview(0);
    } else {
      setSelected(Math.max(0, results().findIndex((r) => r.index === o.current)));
      if (moved) preview(selected());
    }
  }));

  const items = () =>
    results().map((r): QuickItem => ({
      key: String(r.index),
      label: r.item.text,
      matches: r.matches,
      badge: `H${r.item.level}`,
      indent: props.filter ? 0 : r.item.level - minLevel(),
      hint: r.item.linkable ? <Hash size={12} class="QuickOpen__linkable" /> : undefined,
    }));

  return (
    <QuickPick
      items={items()}
      selected={selected()}
      onSelect={(i) => {
        setSelected(i);
        preview(i);
      }}
      onAccept={(i, alt) => {
        const r = results()[i];
        if (r) window.browserAPI.outlineAccept(r.index, alt);
      }}
      empty={outline() === null ? 'Reading the page…' : outline()!.items.length ? 'No matching headings' : 'No headings in this page'}
      footer={
        <>
          <span><kbd class="QuickOpen__key">{ENTER}</kbd> go</span>
          <span><kbd class="QuickOpen__key">{MOD}{ENTER}</kbd> go and copy link (<Hash size={10} class="QuickOpen__linkable" />)</span>
          <span><kbd class="QuickOpen__key">Esc</kbd> back to where you were</span>
        </>
      }
    />
  );
}

/* ────── # History ────── */

const HISTORY_LIMIT = 50;

function HistoryList(props: { filter: string }) {
  const [entries, setEntries] = createSignal<HistoryEntry[]>([]);
  const [selected, setSelected] = createSignal(0);

  onMount(() => {
    window.browserAPI.historyGetAll().then(setEntries, () => {});
  });

  const fuse = createMemo(
    () =>
      new Fuse(entries(), {
        keys: [
          { name: 'title', weight: 0.6 },
          { name: 'url', weight: 0.4 },
        ],
        threshold: 0.4,
        ignoreLocation: true,
        includeMatches: true,
      }),
  );

  const results = createMemo(() => {
    if (!props.filter) return entries().slice(0, HISTORY_LIMIT).map((entry) => ({ entry, matches: undefined as Matches | undefined }));
    return fuse()
      .search(props.filter, { limit: HISTORY_LIMIT })
      .map((r) => ({
        entry: r.item,
        // Only matches in the title can be highlighted: that is what the label shows.
        matches: r.item.title ? significant(r.matches?.find((m) => m.key === 'title')?.indices, props.filter) : undefined,
      }));
  });

  createEffect(on(() => props.filter, () => setSelected(0)));

  const items = () =>
    results().map(({ entry, matches }): QuickItem => ({
      key: entry.id,
      label: entry.title || entry.url,
      matches,
      detail: entry.title ? entry.url : undefined,
      icon: <Clock size={14} />,
    }));

  return (
    <QuickPick
      items={items()}
      selected={selected()}
      onSelect={setSelected}
      onAccept={(i, alt) => {
        const entry = results()[i]?.entry;
        if (!entry) return;
        if (alt) window.browserAPI.navigateActiveTab(entry.url);
        else window.browserAPI.openUrl(entry.url);
      }}
      empty="No matching pages in history"
      footer={
        <>
          <span><kbd class="QuickOpen__key">{ENTER}</kbd> open in a new tab</span>
          <span><kbd class="QuickOpen__key">{MOD}{ENTER}</kbd> open in this tab</span>
        </>
      }
    />
  );
}

/* ────── ? Help ────── */

const HELP: Array<{ prefix: string; label: string; command?: CommandId }> = [
  { prefix: '', label: 'Open tabs', command: 'tab.switch' },
  { prefix: '>', label: 'Commands', command: 'view.commandPalette' },
  { prefix: '@', label: 'Headings in this page', command: 'page.goToHeading' },
  { prefix: '#', label: 'History' },
];

function HelpList(props: { setQuery: (query: string) => void }) {
  const [selected, setSelected] = createSignal(0);
  const items = HELP.map((h): QuickItem => {
    const accelerator = h.command && commandAccelerator(h.command, isMac);
    return {
      key: h.prefix || 'tabs',
      label: h.label,
      badge: h.prefix || '·',
      hint: accelerator ? <Keys accelerator={accelerator} /> : undefined,
    };
  });
  return (
    <QuickPick
      items={items}
      selected={selected()}
      onSelect={setSelected}
      onAccept={(i) => props.setQuery(HELP[i].prefix)}
      empty=""
      footer={<span>Type the character first, then what to search for.</span>}
    />
  );
}

/** The list for a query that starts with one of QUICK_OPEN_PREFIXES. */
export function QuickOpenList(props: { query: string; setQuery: (query: string) => void }) {
  let rootRef: HTMLDivElement | undefined;
  const prefix = () => quickOpenPrefix(props.query);
  const filter = () => props.query.slice(1).trim();
  // Extension popups open below the top-left corner of the box, as from the Extensions panel.
  const anchor = () => {
    const rect = (rootRef?.parentElement ?? rootRef)?.getBoundingClientRect();
    return { x: rect?.left ?? 0, y: rect?.top ?? 0 };
  };

  return (
    <div class="QuickOpen" ref={rootRef}>
      <Switch>
        <Match when={prefix() === '>'}>
          <CommandList filter={filter()} anchor={anchor} />
        </Match>
        <Match when={prefix() === '@'}>
          <OutlineList filter={filter()} />
        </Match>
        <Match when={prefix() === '#'}>
          <HistoryList filter={filter()} />
        </Match>
        <Match when={prefix() === '?'}>
          <HelpList setQuery={props.setQuery} />
        </Match>
      </Switch>
    </div>
  );
}
