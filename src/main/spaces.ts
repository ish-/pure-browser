/**
 * Spaces, as in Arc: sets of tabs, app-wide. A window shows one space at a time and switches it in
 * place (⌃1 – ⌃9); a space shows in one window at most. A space is a TabManager: a window shows it
 * with attachTo, and a space switched away from is detached, its pages running on hidden.
 *
 * A new window comes with a new unnamed space. A name keeps a space: closing the window of a named
 * space leaves it in the list, its tabs asleep, while an unnamed one goes with its window, as one
 * entry of ⌘⇧T (closedTabs.ts). An unnamed space a window switched away from stays while it has a
 * page other than browser:// ones. See docs/architecture/spaces.md.
 *
 * This module holds the list and reads the session's format; main.ts switches the windows.
 */
import type { BrowserWindow, Rectangle } from 'electron';
import type { TabManager, TabManagerState } from './TabManager';
import { noteTabIds, uniqueTabIds } from './tabIds';

/** What makes a tab set a space (TabManager.space). */
export interface SpaceInfo {
  /** `space-<n>`, kept in the session. */
  id: string;
  /** Given by the user. Without one the space is transit: it goes when its window closes. */
  name?: string;
  /** An emoji, given by the user. */
  icon?: string;
  /** `#rrggbb` from src/shared/spaceColors.ts: the title bar and the page border take it (windowControls.ts). */
  color?: string;
}

/** A space as session.json and ⌘⇧T keep it. */
export type SpaceState = TabManagerState & SpaceInfo;

/** A window as session.json keeps it. */
export interface WindowState {
  bounds: Rectangle;
  /** The window's own title bar (⌘⇧D). Absent in sessions from before, whose windows take newWindowTitleBar's. */
  titleBar?: 'pinned' | 'auto';
  /** The space it shows. */
  spaceId: string;
}

/** A window of a session saved before spaces: it held its tabs itself. */
type OldWindowState = TabManagerState & Omit<WindowState, 'spaceId'>;

export interface SessionData {
  spaces?: SpaceState[];
  windows?: Array<WindowState | OldWindowState>;
}

const PREFIX = 'space-';
let next = 0;

/** The spaces, in the order ⌃1 – ⌃9 count them. */
const spaces: TabManager[] = [];

/** A space id no space of this run has had, nor any noted with `noteSpaceIds`. */
export function newSpaceId(): string {
  return `${PREFIX}${next++}`;
}

/** Ids read from disk: `newSpaceId` never gives them out. */
export function noteSpaceIds(ids: Iterable<string>): void {
  for (const id of ids) {
    const n = id.startsWith(PREFIX) ? Number(id.slice(PREFIX.length)) : NaN;
    if (Number.isInteger(n) && n >= next) next = n + 1;
  }
}

export function allSpaces(): readonly TabManager[] {
  return spaces;
}

export function addSpace(space: TabManager): void {
  if (!spaces.includes(space)) spaces.push(space);
}

/** Put `space` before `before` in the order (null: last): the row's order, and ⌃1 – ⌃9's. */
export function moveSpace(space: TabManager, before: TabManager | null): void {
  const i = spaces.indexOf(space);
  if (i < 0 || before === space) return;
  spaces.splice(i, 1);
  const at = before ? spaces.indexOf(before) : -1;
  spaces.splice(at < 0 ? spaces.length : at, 0, space);
}

export function removeSpace(space: TabManager): void {
  const i = spaces.indexOf(space);
  if (i >= 0) spaces.splice(i, 1);
}

export function spaceById(id: string): TabManager | undefined {
  return spaces.find((s) => s.space.id === id);
}

/** ⌃1 – ⌃8: the nth space; ⌃9: the last, as ⌘9 is the last tab. */
export function spaceByNumber(n: number): TabManager | undefined {
  return n === 9 ? spaces[spaces.length - 1] : spaces[n - 1];
}

export function spaceState(space: TabManager): SpaceState {
  return { ...space.getState(), ...space.space };
}

const isSpaceState = (s: unknown): s is SpaceState =>
  typeof (s as SpaceState | null)?.id === 'string' && Array.isArray((s as SpaceState).tabs);

const isOldWindow = (w: WindowState | OldWindowState): w is OldWindowState => Array.isArray((w as OldWindowState).tabs);

/**
 * The spaces and windows of a saved session, an older one too: each window of a session from
 * before spaces becomes an unnamed space of its own. Tab ids come out unique across the spaces
 * (uniqueTabIds), and so do space ids; a window whose space is missing, or shown by an earlier
 * window, is left out. Unnamed spaces with no tabs are left out too, unless a window shows them.
 */
export function readSession(data: SessionData): { spaces: SpaceState[]; windows: WindowState[] } {
  const saved = Array.isArray(data.spaces) ? data.spaces.filter(isSpaceState) : [];
  const windows = Array.isArray(data.windows) ? data.windows.filter((w) => w && typeof w === 'object') : [];
  const old = windows.filter(isOldWindow);
  noteSpaceIds(saved.map((s) => s.id));
  noteTabIds([...saved, ...old].flatMap((s) => s.tabs.map((t) => t.id)));

  const takenTabs = new Set<string>();
  const result: SpaceState[] = [];
  for (const s of saved) {
    if (result.some((r) => r.id === s.id)) continue;
    result.push(uniqueTabIds(s, takenTabs));
  }
  const shown: WindowState[] = [];
  for (const w of windows) {
    if (isOldWindow(w)) {
      if (w.tabs.length === 0) continue;
      const { bounds, titleBar, ...state } = w;
      const id = newSpaceId();
      result.push({ ...uniqueTabIds(state, takenTabs), id });
      shown.push({ bounds, titleBar, spaceId: id });
    } else if (result.some((s) => s.id === w.spaceId) && !shown.some((x) => x.spaceId === w.spaceId)) {
      shown.push({ bounds: w.bounds, titleBar: w.titleBar, spaceId: w.spaceId });
    }
  }
  return {
    spaces: result.filter((s) => s.name || s.tabs.length > 0 || shown.some((w) => w.spaceId === s.id)),
    windows: shown,
  };
}

/** A space as the tab switcher's row shows it (src/renderer/components/TabSwitcher/SpaceBar.tsx). */
export interface SpaceRowInfo {
  id: string;
  name?: string;
  icon?: string;
  /** Shown by the window that asks. */
  current: boolean;
  /** Shown by another window: choosing it brings that window to the front. */
  elsewhere: boolean;
  /** Its ⌃ number (spaceByNumber). */
  number?: number;
  /** Its colour (SpaceInfo.color): its icon is tinted with it. */
  color?: string;
  tabCount: number;
  /** Its active tab: an unnamed space shows that tab's icon, and its title in the tooltip. */
  activeTitle?: string;
  activeUrl?: string;
  activeFavicon?: string;
}

/** The row for the switcher of `win`. */
export function spaceRows(win: BrowserWindow | null): SpaceRowInfo[] {
  return spaces.map((s, i) => {
    const shownIn = s.window();
    const { tabCount, title, url, favicon } = s.summary();
    return {
      id: s.space.id,
      name: s.space.name,
      icon: s.space.icon,
      color: s.space.color,
      current: !!win && shownIn === win,
      elsewhere: !!shownIn && shownIn !== win,
      number: i < 8 ? i + 1 : i === spaces.length - 1 ? 9 : undefined,
      tabCount,
      activeTitle: title,
      activeUrl: url,
      activeFavicon: favicon,
    };
  });
}

/** A tab of another space, as ⌘P's search lists it below the window's own tabs (TabSwitcher.tsx). */
export interface SpaceTabInfo {
  id: string;
  title: string;
  url: string;
  favicon?: string;
  asleep: boolean;
  spaceId: string;
  spaceName?: string;
  spaceIcon?: string;
}

/** The tabs of every space but the one `win` shows, space by space in the row's order. */
export function otherSpacesTabs(win: BrowserWindow | null): SpaceTabInfo[] {
  return spaces.flatMap((s) => {
    if (win && s.window() === win) return [];
    const { id: spaceId, name: spaceName, icon: spaceIcon } = s.space;
    return s.tabList().map((t) => ({ ...t, spaceId, spaceName, spaceIcon }));
  });
}

/** A name as the user typed it: trimmed, at most 60 characters; empty for none. */
export function cleanSpaceName(name: unknown): string {
  return String(name ?? '').trim().slice(0, 60);
}

/** An icon: the first character as the eye sees it (one emoji, flags and skin tones included); empty for none. */
export function cleanSpaceIcon(icon: unknown): string {
  const text = String(icon ?? '').trim();
  const first = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)[Symbol.iterator]().next();
  return first.done ? '' : first.value.segment.slice(0, 16);
}
