import { app, type BrowserWindow } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { writeFileAtomic } from './writeFileAtomic';
import { noteTabIds } from './tabIds';
import { noteSpaceIds } from './spaces';
import type { TabManagerState } from './TabManager';

/*
 * What ⌘⇧T brings back (TabManager.reopenClosedTab): closed tabs of all spaces, closed windows
 * with their unnamed space (spaces.ts) and deleted spaces, newest last, with their history and page state as the session saves them. Kept across restarts
 * in `closed-tabs.json`, written a second after a change and at quit (flushClosedTabs). Closing the
 * whole app records nothing: the session brings its windows back.
 */

const FILE = path.join(app.getPath('userData'), 'closed-tabs.json');
/** Entries kept, a closed window counting as one. */
const MAX_ENTRIES = 25;
/**
 * Tabs kept in all, a closed window counting its own: about 10 KB each in a session measured
 * (up to 50 KB with a long history). The newest entry stays whatever its size.
 */
const MAX_TABS = 300;
const SAVE_DELAY_MS = 1000;

/** A closed tab. */
export type ClosedTab = TabManagerState['tabs'][number] & {
  kind: 'tab';
  /** Space it was closed in: its position counts only there. */
  spaceId?: string;
  /** Its place in that space's openOrder. */
  openIndex: number;
  /** A pinned tab's page, closed while the tab stayed (closePinnedTab): it comes back into that tab. */
  pinnedId?: string;
};

/** A closed window with its space and all its tabs (main.ts). Before spaces, the window and its tabs. */
export interface ClosedWindow<W extends TabManagerState = TabManagerState> {
  kind: 'window';
  window: W;
}

/** A deleted space with all its tabs (main.ts): it comes back into the window ⌘⇧T is pressed in. */
export interface ClosedSpace<S extends TabManagerState = TabManagerState> {
  kind: 'space';
  space: S;
}

export type ClosedEntry = ClosedTab | ClosedWindow | ClosedSpace;

let stack: ClosedEntry[] | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let reopenWindow: ((entry: ClosedWindow) => void) | null = null;
let reopenSpace: ((entry: ClosedSpace, win: BrowserWindow | null) => void) | null = null;

/** The tabs of an entry: a closed tab's own, or those of a window's or a deleted space's. */
const entryTabs = (e: ClosedEntry): Array<{ id: string }> => (e.kind === 'window' ? e.window.tabs : e.kind === 'space' ? e.space.tabs : [e]);
const tabCount = (e: ClosedEntry) => entryTabs(e).length;

function isEntry(e: unknown): e is ClosedEntry {
  const entry = e as ClosedEntry | null;
  if (entry?.kind === 'tab') return typeof entry.url === 'string';
  if (entry?.kind === 'window') return Array.isArray(entry.window?.tabs) && entry.window.tabs.length > 0;
  if (entry?.kind === 'space') return Array.isArray(entry.space?.tabs);
  return false;
}

function load(): ClosedEntry[] {
  if (stack) return stack;
  try {
    const data: unknown = JSON.parse(fs.readFileSync(FILE, 'utf-8'));
    stack = Array.isArray(data) ? data.filter(isEntry) : [];
  } catch {
    stack = [];
  }
  for (const e of stack) {
    // Before spaces: the window it was closed in, an id of that run.
    if (e.kind === 'tab') delete (e as { windowId?: number }).windowId;
    noteTabIds(entryTabs(e).map((t) => t.id));
    const spaceId = e.kind === 'window' ? (e.window as { id?: unknown }).id : e.kind === 'space' ? (e.space as { id?: unknown }).id : e.spaceId;
    if (typeof spaceId === 'string') noteSpaceIds([spaceId]);
  }
  return stack;
}

function save() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  try {
    writeFileAtomic(FILE, JSON.stringify(load()));
  } catch (err) {
    console.error('[ClosedTabs] Failed to save:', err);
  }
}

function saveSoon() {
  if (!saveTimer) saveTimer = setTimeout(save, SAVE_DELAY_MS);
}

/** Reads the file. Call before the session is loaded, so that new tab ids pass the ids in it. */
export function loadClosedTabs(): void {
  load();
}

/** How main.ts opens a closed window again. */
export function onReopenWindow(open: (entry: ClosedWindow) => void): void {
  reopenWindow = open;
}

/** How main.ts brings a deleted space back, into the window ⌘⇧T was pressed in. */
export function onReopenSpace(open: (entry: ClosedSpace, win: BrowserWindow | null) => void): void {
  reopenSpace = open;
}

export function pushClosed(entry: ClosedEntry): void {
  const list = load();
  list.push(entry);
  let tabs = list.reduce((n, e) => n + tabCount(e), 0);
  while (list.length > MAX_ENTRIES || (tabs > MAX_TABS && list.length > 1)) tabs -= tabCount(list.shift()!);
  saveSoon();
}

/** The newest entry, taken off the stack. */
export function popClosed(): ClosedEntry | undefined {
  const entry = load().pop();
  if (entry) saveSoon();
  return entry;
}

/** Opens a closed window again (main.ts's createWindow). */
export function reopenClosedWindow(entry: ClosedWindow): void {
  if (!reopenWindow) throw new Error('Sygn: closed windows cannot be reopened before main.ts registers how');
  reopenWindow(entry);
}

/** Brings a deleted space back (main.ts). */
export function reopenClosedSpace(entry: ClosedSpace, win: BrowserWindow | null): void {
  if (!reopenSpace) throw new Error('Sygn: deleted spaces cannot be reopened before main.ts registers how');
  reopenSpace(entry, win);
}

/** Writes a pending change now: at quit. */
export function flushClosedTabs(): void {
  if (saveTimer) save();
}

/** "Clear all browsing data" and clearDataOnExit: addresses and form contents. */
export function clearClosedTabs(): void {
  stack = [];
  save();
}
