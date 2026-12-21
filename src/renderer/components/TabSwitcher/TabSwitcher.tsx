import { createSignal, createMemo, onMount, onCleanup, createEffect, on, Show, type JSX } from 'solid-js';
import { Search, X, Volume2, VolumeX, Bot, Pin } from 'lucide-solid';
import type { TabInfo, ArchivedTabInfo, SpaceTabInfo, SpaceRowInfo, ContextMenuItem, TabAction } from '@/preload/preload-ui';
import { heldKeysOf, parseAccelerator, type CommandId } from '@/shared/commands';
import { settingsOrigin } from '@/shared/siteSettings';
import { accelerator } from '@/renderer/keyBindings';
import { QuickOpenList, quickOpenPrefix, QUICK_OPEN_PLACEHOLDERS } from '@/renderer/components/QuickOpen/QuickOpen';
import { PAGE_FIELDS, searchWords } from '@/renderer/search/wordSearch';
import { pageAddress } from '@/renderer/search/pageAddress';
import { PageKindIcon } from '@/renderer/components/PageKindIcon/PageKindIcon';
import { DEFAULT_SEARCH, fileUrlOfPath, loadSearchEngines, resolveInput, resolveTyped } from '@/renderer/search/resolveInput';
import { createTabDrag } from './tabDrag';
import { SpaceBar } from './SpaceBar';
import './TabSwitcher.css';

export type Tab = TabInfo;

/**
 * A row: an open tab, a tab of another space while searching (`otherSpace`), one from the archive
 * (src/main/tabArchive.ts), whose id is `archived:<id>`, or the last row while searching, which
 * opens the query in a new tab (`searchUrl`), as the omnibar's Search row does.
 */
type Row = Tab & { archivedAt?: number; searchUrl?: string; otherSpace?: { id: string; name?: string; icon?: string } };

const isMac = navigator.platform.startsWith('Mac');
/** How long the modifier is held alone before the rows show their numbers: a chord (⌘W, a quick ⌘P) shows none. */
const NUMBERS_DELAY_MS = 250;

/** Whether an event has every one of these modifiers (KeyboardEvent.key names) down. */
const allDown = (e: KeyboardEvent | PointerEvent, keys: string[]) =>
  keys.length > 0 && keys.every((k) => (k === 'Meta' ? e.metaKey : k === 'Control' ? e.ctrlKey : e.altKey));

/**
 * The modifiers of ⌘1 (⌘ on macOS, Ctrl elsewhere, or what the user bound tab.select1 to), and the
 * numbers whose command is those modifiers with that digit: only those rows show their number.
 */
function tabNumberKeys(): { mods: string[]; numbers: Set<number> } {
  const first = accelerator('tab.select1');
  const mods = heldKeysOf(first, isMac);
  const numbers = new Set<number>();
  if (!first) return { mods, numbers };
  const want = [...parseAccelerator(first, isMac).mods].sort().join('+');
  for (let n = 1; n <= 9; n++) {
    const acc = accelerator(`tab.select${n}` as CommandId);
    if (!acc) continue;
    const { mods: m, key } = parseAccelerator(acc, isMac);
    if (key === String(n) && [...m].sort().join('+') === want) numbers.add(n);
  }
  return { mods, numbers };
}

const ARCHIVED_PREFIX = 'archived:';
/** Archived tabs listed below the open ones, at most. */
const ARCHIVED_MAX = 20;
/** Tabs of other spaces listed below the window's own, at most. */
const OTHER_SPACES_MAX = 20;
const SEARCH_ID = 'search:';
/** The ids of Move to Space's items in a row's menu: this prefix and the space's id. */
const SPACE_ITEM = 'space:';

function filterTabs(tabs: Tab[], query: string): Tab[] {
  return query.trim() ? searchWords(tabs, query, PAGE_FIELDS) : tabs;
}

function archivedRow(a: ArchivedTabInfo): Row {
  return { id: ARCHIVED_PREFIX + a.id, title: a.title, url: a.url, favicon: a.favicon, audible: false, muted: false, asleep: true, archivedAt: a.archivedAt };
}

function otherSpaceRow(t: SpaceTabInfo): Row {
  return { id: t.id, title: t.title, url: t.url, favicon: t.favicon, audible: false, muted: false, asleep: t.asleep, otherSpace: { id: t.spaceId, name: t.spaceName, icon: t.spaceIcon } };
}

/** A space in Move to Space: its icon and name, an unnamed one by its tab in front. */
function spaceLabel(space: SpaceRowInfo): string {
  const title = space.activeTitle && space.activeTitle.length > 40 ? `${space.activeTitle.slice(0, 39)}…` : space.activeTitle;
  const name = space.name ?? `Unnamed space${title ? `: ${title}` : ''}`;
  return space.icon ? `${space.icon}  ${name}` : name;
}

/** "today", "yesterday", "3 days ago", "5 weeks ago". */
function ago(time: number): string {
  const days = Math.floor((Date.now() - time) / 86_400_000);
  if (days < 1) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  return `${Math.floor(days / 7)} weeks ago`;
}

/** The page's icon (a data URL from src/main/favicon.ts); without one or if it fails to decode, a globe or a local file's kind. */
function Favicon(props: { src?: string; url: string }) {
  const [failed, setFailed] = createSignal(false);
  createEffect(on(() => props.src, () => setFailed(false), { defer: true }));
  return (
    <Show when={props.src && !failed()} fallback={<PageKindIcon url={props.url} size={16} />}>
      <img class="TabSwitcher__item-favicon" src={props.src} alt="" onError={() => setFailed(true)} />
    </Show>
  );
}

/**
 * A row button (pin, mute, close). A right click on it opens the row's menu, but in the Ctrl+Tab list
 * (`ctrlClicks`) Ctrl is held down for as long as the list is open, and macOS turns Ctrl+click into a
 * right click (a `contextmenu`, no `click`): there it runs the button.
 */
function RowAction(props: { title: string; class?: string; run: () => void; ctrlClicks: boolean; children: JSX.Element }) {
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
        if (!props.ctrlClicks || !e.ctrlKey) return; // the row's menu
        e.preventDefault();
        e.stopPropagation();
        props.run();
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
  /** The modifiers still down from the hotkey that opened the box (['Meta'] after ⌘P): held on, the rows show their numbers. */
  heldKeys?: string[];
}

export function TabSwitcher(props: TabSwitcherProps) {
  const [searchQuery, setSearchQuery] = createSignal('');
  const [selectedIndex, setSelectedIndex] = createSignal(0);
  const [currentIntent, setCurrentIntent] = createSignal(props.intent || 'search');
  const [archived, setArchived] = createSignal<Row[]>([]);
  const [otherSpaces, setOtherSpaces] = createSignal<Row[]>([]);
  const [search, setSearch] = createSignal(DEFAULT_SEARCH);
  loadSearchEngines(setSearch);
  let inputRef: HTMLInputElement | undefined;
  let listRef: HTMLUListElement | undefined;

  /** A leading `>`, `@`, `#` or `?` swaps the tab list for another list (QuickOpen). */
  const prefix = () => (currentIntent() === 'search' ? quickOpenPrefix(searchQuery()) : null);

  /**
   * ⌘ (Ctrl) held: each tab's row shows the number ⌘1 – ⌘9 switch to (TabInfo.number), counted in
   * open order whatever the list shows, so a filtered list shows the numbers it would have unfiltered.
   */
  const [modHeldLong, setModHeldLong] = createSignal(false);
  let numbersTimer: ReturnType<typeof setTimeout> | undefined;
  const cancelNumbers = () => {
    clearTimeout(numbersTimer);
    numbersTimer = undefined;
  };
  const holdMod = (held: boolean) => {
    if (!held) {
      cancelNumbers();
      setModHeldLong(false);
    } else if (!modHeldLong() && numbersTimer === undefined) {
      numbersTimer = setTimeout(() => {
        numbersTimer = undefined;
        setModHeldLong(true);
      }, NUMBERS_DELAY_MS);
    }
  };
  /** Not in the Ctrl+Tab list (recent order, and Ctrl is ⌘1 – ⌘9's modifier outside macOS) or a QuickOpen list. */
  const showNumbers = () => modHeldLong() && currentIntent() === 'search' && !prefix();
  const numberKeys = createMemo(tabNumberKeys);
  /** The Ctrl+Tab list selects when these are let go: the modifiers of Next / Previous Recent Tab. */
  const navigateKeys = createMemo(() => [
    ...new Set([...heldKeysOf(accelerator('tab.next'), isMac), ...heldKeysOf(accelerator('tab.previous'), isMac)]),
  ]);

  /**
   * Cmd+P / Cmd+E with nothing typed: the tabs in open order (main sends them so when the box opens
   * as 'search'), pinned tabs in a section of their own above the others, and rows can be dragged
   * or moved with Alt+↑/↓. Ctrl+Tab's recent order and search results are one plain list.
   */
  const sectioned = () => (props.intent ?? 'search') === 'search' && currentIntent() === 'search' && !searchQuery().trim();

  // Tracks opening only: a tab list update must not wipe the query.
  createEffect(on([() => props.intent || 'search', () => props.openCount] as const, ([intent]) => {
    setCurrentIntent(intent);
    // Reset selection and query on every open, e.g. Cmd+E pressed while navigate
    // mode is already open (tabs list and ordering both change), or Cmd+Shift+P while Cmd+P is.
    const query = intent === 'search' ? props.query ?? '' : '';
    setSearchQuery(query);
    // Ctrl+Tab starts on the tab before the current one (recent order); Cmd+P / Cmd+E on the
    // current tab, in open order, scrolled to the middle of the list if it is out of view.
    if (intent === 'navigate') {
      setSelectedIndex(props.tabs.length > 1 ? 1 : 0);
    } else {
      setSelectedIndex(query ? 0 : Math.max(0, props.tabs.findIndex((t) => t.active)));
      requestAnimationFrame(() => scrollToSelected('center'));
    }
    // The modifier of the hotkey that opened the box is still down: no key event says so.
    holdMod(false);
    const mods = numberKeys().mods;
    if (mods.length > 0 && mods.every((k) => props.heldKeys?.includes(k))) holdMod(true);
    // Searching finds archived tabs below the open ones.
    window.browserAPI?.archivedTabs?.().then((list) => setArchived(list.map(archivedRow)), () => setArchived([]));
    // And the tabs of the other spaces (src/main/spaces.ts) between the two.
    window.browserAPI?.spacesTabs?.().then((list) => setOtherSpaces(list.map(otherSpaceRow)), () => setOtherSpaces([]));
    // Focus the search input when switching to search mode
    if (intent === 'search') inputRef?.focus();
  }));

  /** Used by the `?` list to switch to another list. */
  const setQuery = (query: string) => {
    setSearchQuery(query);
    setSelectedIndex(0);
    inputRef?.focus();
  };

  /** The open tabs that match, then, while searching, those of the other spaces, the archived ones and the Search row. */
  const rowsFor = (tabs: Tab[]): Row[] => {
    const query = searchQuery();
    const open: Row[] = filterTabs(tabs, query);
    if (currentIntent() !== 'search' || !query.trim()) return open;
    return [
      ...open,
      ...searchWords(otherSpaces(), query, PAGE_FIELDS).slice(0, OTHER_SPACES_MAX),
      ...searchWords(archived(), query, PAGE_FIELDS).slice(0, ARCHIVED_MAX),
      searchRow(query.trim()),
    ];
  };
  /**
   * Opens the query in a new tab: a URL as typed, else a search with the engine of the settings, or
   * of a shortcut typed first (src/shared/searchEngines.ts; not an extension's, which only the omnibar has).
   */
  const searchRow = (query: string): Row => {
    const { url, engine, query: words } = resolveTyped(query, search(), window.browserAPI?.homeDir());
    const verb = fileUrlOfPath(query, window.browserAPI?.homeDir()) ? 'Open' : 'Search';
    const title = engine && words !== query ? (words ? `Search ${engine.name} for "${words}"` : `Go to ${engine.name}`) : `${verb} "${query}"`;
    return { id: SEARCH_ID, title, url, searchUrl: url, audible: false, muted: false };
  };
  const filteredTabs = () => rowsFor(props.tabs);
  /** The keyboard's row. Highlighted by id, so a row being dragged keeps it. */
  const selectedId = () => filteredTabs()[selectedIndex()]?.id;

  const tabDrag = createTabDrag({
    list: () => listRef,
    sections: () => {
      const { pinned, others } = sections();
      return { pinned: pinned.map((r) => r.id), others: others.map((r) => r.id) };
    },
    enabled: sectioned,
    move: (id, beforeId, pinned) => window.browserAPI?.moveTab(id, beforeId, pinned),
    // The row of spaces (SpaceBar.tsx): another space's icon takes the tab, the rest of the row nothing
    targetAt: (x, y) => {
      const el = document.elementFromPoint(x, y);
      if (!el?.closest('.SpaceBar')) return undefined;
      const tile = el.closest<HTMLElement>('[data-space-id]');
      return tile && !tile.classList.contains('--current') ? tile.dataset.spaceId ?? null : null;
    },
    moveTo: (id, spaceId) => window.browserAPI?.moveTabToSpace(id, spaceId),
  });

  /** The rows as shown: while a row is dragged, in the order the drag shows. */
  const sections = createMemo((): { pinned: Row[]; others: Row[] } => {
    const rows = filteredTabs();
    if (!sectioned()) return { pinned: [], others: rows };
    const d = tabDrag.drag();
    if (d) {
      const byId = new Map(rows.map((r) => [r.id, r]));
      const pick = (ids: string[]) => ids.flatMap((id) => byId.get(id) ?? []);
      return { pinned: pick(d.pinned), others: pick(d.others) };
    }
    return { pinned: rows.filter((r) => r.pinned), others: rows.filter((r) => !r.pinned) };
  });

  // The list changed while open (a tab closed from here, a title or audio update, a move):
  // keep the same tab selected, or, if it is gone, the row that took its place.
  // Not `{ defer: true }`: Solid's `on` then skips the first run without keeping its input, and
  // the first change after opening came with no `prevTabs`, so Alt+↑ left the selection behind.
  createEffect(on(() => props.tabs, (tabs, prevTabs) => {
    if (!prevTabs) return;
    tabDrag.listChanged();
    const index = selectedIndex();
    const selected = rowsFor(prevTabs)[index]?.id;
    const list = rowsFor(tabs);
    const kept = list.findIndex(t => t.id === selected);
    setSelectedIndex(kept !== -1 ? kept : Math.max(0, Math.min(index, list.length - 1)));
  }));

  /** Close an open tab (a pinned one stays, unloaded), one of another space, or take an archived one out of the archive. */
  const closeTab = (tabId: string) => {
    if (tabId === SEARCH_ID) return;
    if (otherSpaces().some((row) => row.id === tabId)) {
      window.browserAPI?.tasksCloseTab(tabId);
      setOtherSpaces((list) => list.filter((row) => row.id !== tabId));
      return;
    }
    if (!tabId.startsWith(ARCHIVED_PREFIX)) return window.browserAPI?.closeTab(tabId);
    window.browserAPI?.removeArchivedTab(tabId.slice(ARCHIVED_PREFIX.length));
    setArchived((list) => list.filter((row) => row.id !== tabId));
  };
  /** Switch to an open tab, to one of another space (shown here, or in its window), open an archived one again where it was, or open the search. */
  const activate = (row: Row | undefined) => {
    if (!row || !window.browserAPI) return;
    if (row.searchUrl) window.browserAPI.openUrl(row.searchUrl);
    else if (row.otherSpace) window.browserAPI.tasksOpen(row.id);
    else if (row.id.startsWith(ARCHIVED_PREFIX)) window.browserAPI.restoreArchivedTab(row.id.slice(ARCHIVED_PREFIX.length));
    else window.browserAPI.switchTab(row.id);
  };
  const toggleMute = (tabId: string) => window.browserAPI?.toggleTabMute(tabId);
  const togglePin = (row: Row) => window.browserAPI?.setTabPinned(row.id, !row.pinned);
  const toggleKeepAwake = (row: Row) => window.browserAPI?.setTabKeepAwake(row.id, !row.keepAwake);

  /**
   * A row's menu, on a right click: what its buttons do, and what the tab commands do to the tab in
   * front, done to the row's tab (`tabAction`, src/main/commands.ts). Another space's tab and an
   * archived one get opening, copying and closing.
   */
  const showMenu = async (row: Row) => {
    const api = window.browserAPI;
    if (!api || row.searchUrl) return;
    // The keyboard's row too: ⌘⇧I and Keep Awake's key, shown in the menu, act on the selected row.
    const index = filteredTabs().findIndex((r) => r.id === row.id);
    if (index !== -1) setSelectedIndex(index);
    const copyItems: ContextMenuItem[] = [
      { id: 'copy-url', label: 'Copy URL' },
      { id: 'copy-markdown-link', label: 'Copy as Markdown Link' },
    ];
    let items: ContextMenuItem[];
    if (row.archivedAt || row.otherSpace) {
      items = [
        { id: 'open', label: row.archivedAt ? 'Open Again' : 'Go to Tab' },
        { type: 'separator' },
        ...copyItems,
        { type: 'separator' },
        { id: 'close', label: row.archivedAt ? 'Remove from Archive' : 'Close Tab' },
      ];
    } else {
      const spaces = (await api.spacesList().catch((): SpaceRowInfo[] => [])).filter((s) => !s.current);
      const hasSite = settingsOrigin(row.url) !== null;
      items = [
        { id: 'reload', label: 'Reload', enabled: !row.asleep },
        { type: 'separator' },
        { id: 'pin', label: row.pinned ? 'Unpin Tab' : 'Pin Tab', accelerator: accelerator('tab.togglePin') },
        { id: 'mute', label: row.muted ? 'Unmute Tab' : 'Mute Tab' },
        { id: 'keep-awake', label: 'Keep Awake', checked: !!row.keepAwake, accelerator: accelerator('tab.toggleKeepAwake') },
        // Greyed for what never sleeps (lifecycleCandidates); for the rest main says what holds it (sound, an unsaved form)
        { id: 'sleep', label: 'Put to Sleep', enabled: !row.asleep && !row.active && !row.keepAwake && !row.agent },
        { id: 'share-with-agents', label: row.agent === 'on' ? 'Stop Sharing with Agents' : 'Share with Agents', enabled: !row.asleep && hasSite },
        { type: 'separator' },
        spaces.length > 0
          ? { id: 'move-to-space', label: 'Move to Space', submenu: spaces.map((s) => ({ id: SPACE_ITEM + s.id, label: spaceLabel(s), color: s.color })) }
          : { id: 'move-to-space', label: 'Move to Space', enabled: false },
        { id: 'move-to-new-window', label: 'Move to New Window', enabled: props.tabs.length > 1 },
        { id: 'move-to-other-window', label: 'Move to Other Window' },
        { type: 'separator' },
        ...copyItems,
        { id: 'site-settings', label: 'Site Settings', enabled: hasSite },
        { type: 'separator' },
        { id: 'close', label: 'Close Tab' },
      ];
    }
    const choice = await api.showContextMenu(items);
    // As it is now: the tab may have changed while the menu was open
    const now = filteredTabs().find((r) => r.id === row.id) ?? row;
    if (!choice) return;
    if (choice === 'open') activate(now);
    else if (choice === 'close') closeTab(now.id);
    else if (choice === 'copy-url' || choice === 'copy-markdown-link') api.copyLink(now.url, now.title, choice === 'copy-markdown-link');
    else if (choice === 'pin') togglePin(now);
    else if (choice === 'mute') toggleMute(now.id);
    else if (choice === 'keep-awake') toggleKeepAwake(now);
    else if (choice.startsWith(SPACE_ITEM)) api.moveTabToSpace(now.id, choice.slice(SPACE_ITEM.length));
    else api.tabAction(now.id, choice as TabAction);
  };

  /** Pin / Unpin Tab and Keep Tab Awake while the box is open act on the selected row (TabManager.toggleTabFlag). */
  const toggleSelected = (flag: 'pin' | 'keep-awake') => {
    const row = prefix() ? undefined : filteredTabs()[selectedIndex()];
    if (!row || row.archivedAt || row.searchUrl || row.otherSpace) return;
    if (flag === 'pin') togglePin(row);
    else toggleKeepAwake(row);
  };

  /**
   * Alt+↑/↓: move the selected tab one row, as dragging it would. Past the edge of its section it
   * crosses into the other one, pinned or unpinned, while there is a Pinned section.
   */
  const moveSelected = (dir: -1 | 1) => {
    const id = selectedId();
    if (!sectioned() || tabDrag.drag() || !id || !window.browserAPI) return;
    const pinned = sections().pinned.map((r) => r.id);
    const others = sections().others.map((r) => r.id);
    const inPinned = pinned.includes(id);
    const list = inPinned ? pinned : others;
    const i = list.indexOf(id);
    if (dir === -1) {
      if (i > 0) window.browserAPI.moveTab(id, list[i - 1], inPinned);
      else if (!inPinned && pinned.length > 0) window.browserAPI.moveTab(id, null, true);
    } else if (i < list.length - 1) {
      window.browserAPI.moveTab(id, list[i + 2] ?? null, inPinned);
    } else if (inPinned) {
      window.browserAPI.moveTab(id, others[0] ?? null, false);
    }
  };

  onMount(() => {
    inputRef?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (prefix()) return; // the QuickOpen list handles its own keys
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        moveSelected(e.key === 'ArrowUp' ? -1 : 1);
      } else if (e.key === 'ArrowDown') {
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
        // Nothing matches in the Ctrl+Tab list (Cmd+P has its Search row): open the query.
        if (filteredTabs().length === 0 && searchQuery().trim() !== '') {
          window.browserAPI?.openUrl(resolveInput(searchQuery().trim(), search(), window.browserAPI?.homeDir()));
        } else {
          activate(filteredTabs()[selectedIndex()]);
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

    const handleTabSwitchSelect = () => activate(filteredTabs()[selectedIndex()]);

    // The box mounts on every open: a listener left behind would act on a list long closed.
    const offAction = window.browserAPI?.onTabSwitcherAction?.((action) => {
      if (action === 'toggle-pin') return toggleSelected('pin');
      if (action === 'toggle-keep-awake') return toggleSelected('keep-awake');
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

    const handleKeyUp = (e: KeyboardEvent) => {
      if (currentIntent() === 'navigate' && navigateKeys().includes(e.key)) {
        e.preventDefault();
        handleTabSwitchSelect();
      }
    };

    // The numbers (showNumbers). Every event says whether the modifier is down, so a lost keyup
    // (the keyboard taken elsewhere) ends them at the next key or pointer move.
    const trackModKey = (e: KeyboardEvent) => {
      const mods = numberKeys().mods;
      if (!allDown(e, mods)) holdMod(false);
      else if (e.type === 'keydown' && mods.includes(e.key)) {
        if (!e.repeat) holdMod(true);
      } else if (e.type === 'keydown') cancelNumbers(); // a chord: ⌘W, ⌘⇧I
    };
    const trackModPointer = (e: PointerEvent) => {
      if (!allDown(e, numberKeys().mods)) holdMod(false);
    };
    const dropMod = () => holdMod(false);

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('keydown', trackModKey);
    window.addEventListener('keyup', trackModKey);
    window.addEventListener('pointermove', trackModPointer);
    window.addEventListener('pointerdown', trackModPointer);
    window.addEventListener('blur', dropMod);
    onCleanup(() => {
      offAction?.();
      cancelNumbers();
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('keydown', trackModKey);
      window.removeEventListener('keyup', trackModKey);
      window.removeEventListener('pointermove', trackModPointer);
      window.removeEventListener('pointerdown', trackModPointer);
      window.removeEventListener('blur', dropMod);
    });
  });

  /** Scroll the list to the selected row: just into view as the keys move it, to the middle on opening. */
  function scrollToSelected(block: ScrollLogicalPosition) {
    const id = selectedId();
    const row = id && listRef?.querySelector(`[data-tab-id="${CSS.escape(id)}"]`);
    if (row) row.scrollIntoView({ block });
  }
  createEffect(on(selectedId, () => scrollToSelected('nearest')));

  /**
   * Dragging with no other pinned tab: the search box above the list is where the tab gets pinned
   * (tabDrag.ts counts the pointer above the list as the Pinned section then). Not while the
   * pointer is over the row of spaces, where a drop moves the tab to a space.
   */
  const pinTarget = () => {
    const d = tabDrag.drag();
    return !!d && !d.dropped && d.target === undefined && d.pinned.every((id) => id === d.id);
  };

  const renderRow = (tab: Row) => (
    <li
      data-tab-id={tab.id}
      class={`TabSwitcher__item ${tab.id === selectedId() ? '--selected' : ''} ${tabDrag.drag()?.id === tab.id ? '--dragging' : ''} ${tab.asleep ? '--asleep' : ''}`}
      // Keeps the keyboard in the search box, and the text unselected while a row is dragged
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => tabDrag.onRowPointerDown(e, tab.id)}
      onClick={(e) => {
        e.stopPropagation();
        if (!tabDrag.clickSuppressed()) activate(tab);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        // The Ctrl+Tab list: Ctrl is held down, and macOS turns every click into a right click
        if (currentIntent() === 'navigate') activate(tab);
        else void showMenu(tab);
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
        title={tab.agent === 'on' ? 'Shared with agents' : tab.agent === 'paused' ? 'Shared with agents, paused: this site is not allowed' : tab.archivedAt ? 'Archived: opens again where you left it' : tab.asleep ? 'Asleep: loads again when you switch to it' : undefined}
      >
          <Show when={!tab.searchUrl} fallback={<Search size={16} />}>
            <Show when={tab.agent} fallback={<Favicon src={tab.favicon} url={tab.url} />}>
              <Bot size={16} />
            </Show>
          </Show>
          <Show when={tab.number && numberKeys().numbers.has(tab.number)}>
            <span class="TabSwitcher__item-number">{tab.number}</span>
          </Show>
      </div>
      <div class="TabSwitcher__item-content">
        <span class="TabSwitcher__item-title">{tab.title || pageAddress(tab.url)}</span>
        <span class="TabSwitcher__item-url">
          <Show when={tab.otherSpace}>
            {(space) => <span class="TabSwitcher__item-space">{space().icon ? `${space().icon} ` : ''}{space().name ?? 'Unnamed space'} · </span>}
          </Show>
          <Show when={tab.archivedAt}>
            <span class="TabSwitcher__item-archived">Archived {ago(tab.archivedAt!)} · </span>
          </Show>
          {/* Keep Awake is in the row's menu; the row says it is on */}
          <Show when={tab.keepAwake}>
            <span class="TabSwitcher__item-awake">Kept awake · </span>
          </Show>
          {pageAddress(tab.url)}
        </span>
      </div>
      <div class="TabSwitcher__item-actions">
        <Show when={!tab.archivedAt && !tab.searchUrl && !tab.otherSpace}>
          <RowAction
            // In the Pinned section the section says it; elsewhere the pin does.
            class={`${tab.pinned && !sectioned() ? '--shown' : ''} ${tab.pinned ? '--on' : ''}`}
            title={tab.pinned ? 'Unpin tab' : 'Pin tab'}
            run={() => togglePin(tab)}
            ctrlClicks={currentIntent() === 'navigate'}
          >
            <Pin size={14} />
          </RowAction>
          <RowAction
            class={`${tab.audible || tab.muted ? '--shown' : ''} ${tab.muted ? '--muted' : ''}`}
            title={tab.muted ? 'Unmute tab' : 'Mute tab'}
            run={() => toggleMute(tab.id)}
            ctrlClicks={currentIntent() === 'navigate'}
          >
            {tab.muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
          </RowAction>
        </Show>
        <Show when={!tab.searchUrl}>
          <RowAction
            title={tab.archivedAt ? 'Remove from the archive' : tab.pinned ? 'Close: stays pinned, back at its pinned page' : tab.otherSpace ? 'Close tab in its space' : 'Close tab'}
            run={() => closeTab(tab.id)}
            ctrlClicks={currentIntent() === 'navigate'}
          >
            <X size={14} />
          </RowAction>
        </Show>
      </div>
    </li>
  );

  return (
    <div
      class={`TabSwitcher ${tabDrag.drag() && !tabDrag.drag()!.dropped ? '--dragging' : ''} ${showNumbers() ? '--numbers' : ''}`}
      onClick={(e) => e.stopPropagation()}
    >
      {/* ⌘P / ⌘E: the spaces (src/main/spaces.ts); not in Ctrl+Tab's list or another QuickOpen list */}
      <Show when={currentIntent() === 'search' && !prefix()}>
        <SpaceBar
          dropTarget={tabDrag.drag() && !tabDrag.drag()!.dropped ? tabDrag.drag()!.target : null}
          onEditEnd={() => inputRef?.focus()}
        />
      </Show>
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
        <Show when={pinTarget()}>
          <div class={`TabSwitcher__pin-target ${tabDrag.drag()?.pinned.length ? '--over' : ''}`}>
            <Pin size={14} /> Drop here to pin
          </div>
        </Show>
      </div>

      <Show when={prefix()} fallback={
      <ul class="TabSwitcher__list" ref={listRef}>
        <Show when={sections().pinned.length > 0}>
          <li class="TabSwitcher__section">Pinned</li>
          {sections().pinned.map(renderRow)}
          <Show when={sections().others.length > 0 || tabDrag.drag()}>
            <li class="TabSwitcher__divider" role="separator" />
          </Show>
        </Show>
        {sections().others.map(renderRow)}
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
