import { app } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { writeFileAtomic } from './writeFileAtomic';

/*
 * Archived tabs, as Arc keeps them: a tab not looked at for `tabArchiveAfterHours` is closed into
 * this list (tabLifecycle.ts), with its back/forward history and page state, as the session saves
 * a tab. Cmd+P finds them below the open tabs, and choosing one opens it again where it was
 * (TabManager.restoreArchivedTab). Kept in `archived-tabs.json`, newest first, ARCHIVE_MAX at most.
 */

const ARCHIVE_FILE = path.join(app.getPath('userData'), 'archived-tabs.json');
const ARCHIVE_MAX = 300;

export interface ArchivedTab {
  id: string;
  url: string;
  title: string;
  favicon?: string;
  navHistory?: { entries: string[]; currentIndex: number };
  navEntries?: Electron.NavigationEntry[];
  /** When it was last on screen. */
  lastSeenAt: number;
  archivedAt: number;
}

/** What the tab switcher and browser://settings get: no history. */
export type ArchivedTabInfo = Pick<ArchivedTab, 'id' | 'url' | 'title' | 'favicon' | 'archivedAt'>;

let archive: ArchivedTab[] | null = null;

function load(): ArchivedTab[] {
  if (archive) return archive;
  try {
    const data = JSON.parse(fs.readFileSync(ARCHIVE_FILE, 'utf-8'));
    archive = Array.isArray(data) ? data : [];
  } catch {
    archive = [];
  }
  return archive;
}

function save() {
  try {
    writeFileAtomic(ARCHIVE_FILE, JSON.stringify(load()));
  } catch (err) {
    console.error('[TabArchive] Failed to save:', err);
  }
}

export function archiveTab(tab: Omit<ArchivedTab, 'id' | 'archivedAt'>) {
  const list = load();
  // The same page archived again replaces its older entry.
  const same = list.findIndex((t) => t.url === tab.url);
  if (same !== -1) list.splice(same, 1);
  list.unshift({ ...tab, id: randomUUID(), archivedAt: Date.now() });
  list.length = Math.min(list.length, ARCHIVE_MAX);
  save();
}

export function listArchivedTabs(): ArchivedTabInfo[] {
  return load().map(({ id, url, title, favicon, archivedAt }) => ({ id, url, title, favicon, archivedAt }));
}

/** Take a tab out of the archive, to open it again. */
export function takeArchivedTab(id: string): ArchivedTab | undefined {
  const list = load();
  const index = list.findIndex((t) => t.id === id);
  if (index === -1) return undefined;
  const [tab] = list.splice(index, 1);
  save();
  return tab;
}

export function removeArchivedTab(id: string) {
  const list = load();
  const index = list.findIndex((t) => t.id === id);
  if (index === -1) return;
  list.splice(index, 1);
  save();
}

export function clearArchivedTabs() {
  archive = [];
  save();
}
