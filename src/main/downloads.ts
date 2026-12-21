/**
 * Downloads: every download of the default session, listed on browser://downloads.
 *
 * - A local file (`file:`, one Chromium does not show) is not downloaded: `openLocalFile` shows it.
 * - `will-download` picks the save path: the folder from Settings → Downloads, with " (1)",
 *   " (2)"… added when the name is taken, or Electron's save dialog opened in that folder while
 *   "Ask where to save each file" is on. A download whose dialog was cancelled is not listed.
 * - The list is kept in `downloads.json` in userData, newest first, at most MAX_ENTRIES. A
 *   download still running at quit is listed as interrupted on the next start: Retry downloads
 *   it again from the start (resuming across restarts would need `createInterruptedDownload`).
 * - Changes reach browser://downloads as deltas (`DownloadsDelta`): at once when a state
 *   changes, at most every FLUSH_MS while bytes arrive.
 * - While something downloads, the Dock icon (the taskbar button elsewhere) shows the overall
 *   progress; on macOS a finished file bounces the Downloads stack.
 * - The title bar's Downloads button follows `DownloadsIndicator` (deps.indicator): the running
 *   downloads' progress, and a dot for a finished file that is `unseen`: neither opened nor yet
 *   listed on a browser://downloads page in front (markDownloadsSeen). A download saved without
 *   the dialog tells its window (deps.started).
 * - `opened`: opened from browser://downloads, or by macOS after the download started
 *   (lastUsedDate.ts), asked when the list is read, at start and when the app becomes active.
 */
import { app, BrowserWindow, session, shell } from 'electron';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { writeFileAtomic } from './writeFileAtomic';
import { lastUsedDates } from './lastUsedDate';

export type DownloadState = 'progressing' | 'paused' | 'completed' | 'cancelled' | 'interrupted';

export interface DownloadEntry {
  id: string;
  /** The URL the download started from. */
  url: string;
  filename: string;
  /** Empty while the save dialog is open; such entries are not listed. */
  savePath: string;
  mimeType: string;
  /** 0 when the server sent no length. */
  totalBytes: number;
  receivedBytes: number;
  state: DownloadState;
  /** ms since the epoch */
  startTime: number;
  endTime?: number;
  /** Completed and opened since: from the list, or by macOS (lastUsedDate.ts). */
  opened?: boolean;
  /** Completed, and no browser://downloads page in front has listed it since (markDownloadsSeen). */
  unseen?: boolean;
  // Filled in when the entry is sent, never saved:
  /** Bytes per second, while progressing. */
  speed?: number;
  /** Paused or interrupted, and Chromium can go on from where it stopped. */
  canResume?: boolean;
  /** Completed, but the file is no longer at savePath. */
  missing?: boolean;
}

export const DOWNLOAD_ACTIONS = ['pause', 'resume', 'cancel', 'retry', 'open', 'show', 'remove'] as const;
export type DownloadAction = (typeof DOWNLOAD_ACTIONS)[number];

export function isDownloadAction(value: unknown): value is DownloadAction {
  return DOWNLOAD_ACTIONS.includes(value as DownloadAction);
}

/** What changed since the last delta: entries to add or replace, and ids to drop. */
export interface DownloadsDelta {
  upsert: DownloadEntry[];
  remove: string[];
}

/** What the title bar's Downloads button shows (titleBarPage.ts). */
export interface DownloadsIndicator {
  /** The running downloads' overall progress: -1 for none running, 0 – 1, 2 when a length is not known. */
  progress: number;
  /** Every running download is paused. */
  paused: boolean;
  /** A finished download is neither opened nor seen (DownloadEntry.unseen). */
  unseen: boolean;
}

interface DownloadsDeps {
  getSettings: () => { downloadPath: string; askBeforeDownload: boolean; clearDataOnExit: boolean };
  /** Send a delta to every browser:// page. */
  broadcast: (delta: DownloadsDelta) => void;
  /** The title bar's Downloads button changes, in every window. */
  indicator: (state: DownloadsIndicator) => void;
  /** A download started without the save dialog, from `webContents` (null when none). */
  started: (webContents: Electron.WebContents | null, filename: string) => void;
  /**
   * A local file Chromium does not show (a .mov, a .docx, a .csv) was opened: it is shown instead
   * of copied into the Downloads folder (localFiles.ts).
   */
  openLocalFile: (filePath: string, webContents: Electron.WebContents) => void;
}

const MAX_ENTRIES = 500;
const FLUSH_MS = 250;
const SAVE_MS = 1000;
const STATES: readonly DownloadState[] = ['progressing', 'paused', 'completed', 'cancelled', 'interrupted'];

const entries = new Map<string, DownloadEntry>();
/** URLs asked for as downloads (downloadAsked): a local file among them is copied all the same. */
const askedFor = new Set<string>();
/** Items of this run that have not finished; an interrupted item stays here, it may resume. */
const live = new Map<string, Electron.DownloadItem>();
let deps: DownloadsDeps;
let quitting = false;

const dirty = new Set<string>();
const removed = new Set<string>();
let flushTimer: NodeJS.Timeout | null = null;
let saveTimer: NodeJS.Timeout | null = null;
let lastProgress: number | null = null;
let lastIndicator = '';
let checking: Promise<void> | null = null;

const listFile = () => path.join(app.getPath('userData'), 'downloads.json');
const listed = (e: DownloadEntry) => e.savePath !== '';
const isActive = (e: DownloadEntry) => e.state === 'progressing' || e.state === 'paused';

export function setupDownloads(d: DownloadsDeps) {
  deps = d;
  load();
  updateIndicators();
  // A file opened while the browser was closed, or in Finder while it was in the background
  void checkOpened();
  app.on('did-become-active', () => void checkOpened());

  session.defaultSession.on('will-download', (event, item, webContents) => {
    // A file of this disk is no download: a copy of it in Downloads is not what opening it meant,
    // unless a copy was asked for (Download Link, Retry).
    if (item.getURL().startsWith('file:') && !askedFor.delete(item.getURL())) {
      event.preventDefault();
      try {
        deps.openLocalFile(fileURLToPath(item.getURL()), webContents);
      } catch (err) {
        console.error('[Downloads] Not a file path:', item.getURL(), err);
      }
      return;
    }
    const { downloadPath, askBeforeDownload } = deps.getSettings();
    const dir = downloadPath || app.getPath('downloads');
    if (askBeforeDownload) {
      item.setSaveDialogOptions({ defaultPath: path.join(dir, item.getFilename()) });
    } else {
      item.setSavePath(freePath(dir, item.getFilename()));
    }
    track(item);
    // The save dialog says it itself
    if (!askBeforeDownload) deps.started(webContents ?? null, path.basename(item.getSavePath()));
  });

  // Write the list while it still says which downloads were running; the quit cancels them.
  app.on('before-quit', () => {
    if (quitting) return;
    if (deps.getSettings().clearDataOnExit) entries.clear();
    if (saveTimer) clearTimeout(saveTimer);
    save();
    quitting = true;
  });
}

/**
 * Download `url` because the user asked for a copy of it (Download Link, Retry): a local file too
 * is then copied, where opening one only shows it.
 */
export function downloadAsked(target: Electron.WebContents | Electron.Session, url: string): void {
  if (url.startsWith('file:')) askedFor.add(url);
  target.downloadURL(url);
}

/** Every listed download, newest first, with which of them macOS has opened meanwhile. */
export async function listDownloads(): Promise<DownloadEntry[]> {
  await checkOpened();
  return sorted().filter(listed).map(snapshot);
}

/** A browser://downloads page in front listed the downloads: the title bar's dot goes. */
export function markDownloadsSeen() {
  for (const entry of entries.values()) {
    if (!entry.unseen) continue;
    entry.unseen = false;
    changed(entry.id, true);
  }
}

export function downloadAction(id: string, action: DownloadAction) {
  const entry = entries.get(id);
  if (!entry) return;
  const item = live.get(id);
  switch (action) {
    case 'pause':
      if (item && entry.state === 'progressing') {
        item.pause();
        entry.state = 'paused';
        changed(id, true);
      }
      break;
    case 'resume':
      if (item && (entry.state === 'paused' || item.canResume())) {
        item.resume();
        entry.state = 'progressing';
        changed(id, true);
      }
      break;
    case 'cancel':
      item?.cancel(); // 'done' marks it cancelled
      break;
    case 'retry':
      // Go on from where it stopped if Chromium can, else download the URL again as a new entry
      if (item?.canResume()) {
        item.resume();
        entry.state = 'progressing';
        changed(id, true);
      } else {
        item?.cancel();
        removeEntry(id);
        downloadAsked(session.defaultSession, entry.url);
      }
      break;
    case 'open':
      if (entry.state === 'completed') {
        void shell.openPath(entry.savePath).then((err) => {
          if (err) console.error('[Downloads] Failed to open', entry.savePath, err);
        });
        if (!entry.opened || entry.unseen) {
          entry.opened = true;
          entry.unseen = false;
          changed(id, true);
        }
      }
      break;
    case 'show':
      if (entry.savePath) shell.showItemInFolder(entry.savePath);
      break;
    case 'remove':
      item?.cancel();
      removeEntry(id);
      break;
  }
}

/** Forget every download that is not running. The files stay on disk. */
export function clearDownloads() {
  for (const entry of [...entries.values()]) {
    if (!live.has(entry.id)) removeEntry(entry.id);
  }
}

/* ────── Tracking ────── */

function track(item: Electron.DownloadItem) {
  const entry: DownloadEntry = {
    id: randomUUID(),
    url: item.getURL(),
    filename: item.getFilename(),
    savePath: item.getSavePath(),
    mimeType: item.getMimeType(),
    totalBytes: item.getTotalBytes(),
    receivedBytes: item.getReceivedBytes(),
    state: 'progressing',
    startTime: Date.now(),
  };
  entries.set(entry.id, entry);
  live.set(entry.id, item);
  trim();
  changed(entry.id, true);

  item.on('updated', (_event, state) => {
    if (!entries.has(entry.id)) return;
    const before = entry.state + entry.savePath;
    read(entry, item, state === 'interrupted' ? 'interrupted' : item.isPaused() ? 'paused' : 'progressing');
    changed(entry.id, entry.state + entry.savePath !== before);
  });

  item.once('done', (_event, state) => {
    live.delete(entry.id);
    if (!entries.has(entry.id)) return;
    read(entry, item, state);
    // The save dialog was cancelled: nothing was downloaded, and as in Chrome nothing is listed
    if (state === 'cancelled' && !entry.savePath) {
      removeEntry(entry.id);
      return;
    }
    entry.endTime = Date.now();
    if (state === 'completed') entry.unseen = true;
    if (state === 'completed' && process.platform === 'darwin') app.dock?.downloadFinished(entry.savePath);
    changed(entry.id, true);
  });
}

function read(entry: DownloadEntry, item: Electron.DownloadItem, state: DownloadState) {
  const savePath = item.getSavePath();
  if (savePath) {
    entry.savePath = savePath;
    entry.filename = path.basename(savePath);
  }
  entry.mimeType = item.getMimeType();
  entry.totalBytes = item.getTotalBytes();
  entry.receivedBytes = item.getReceivedBytes();
  entry.state = state;
}

/** `name` in `dir`, or "name (1).ext", "name (2).ext"… when a file or a running download has it. */
function freePath(dir: string, name: string): string {
  const taken = new Set([...live.keys()].map((id) => entries.get(id)?.savePath));
  const ext = /(\.tar)?\.[^.]+$/i.exec(name)?.[0] ?? ''; // "a.tar.gz" → "a (1).tar.gz"
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 0; ; n++) {
    const candidate = path.join(dir, n === 0 ? name : `${stem} (${n})${ext}`);
    if (!taken.has(candidate) && !fs.existsSync(candidate)) return candidate;
  }
}

/**
 * Mark the finished downloads that macOS has opened since they started (lastUsedDate.ts); a file
 * that is gone is no news either. One check at a time: a caller during one waits for it.
 */
function checkOpened(): Promise<void> {
  checking ??= (async () => {
    const waiting = [...entries.values()].filter((e) => e.state === 'completed' && !e.opened && e.savePath);
    const present = waiting.filter((e) => fs.existsSync(e.savePath));
    for (const entry of waiting) {
      if (entry.unseen && !present.includes(entry)) {
        entry.unseen = false;
        changed(entry.id, true);
      }
    }
    const dates = await lastUsedDates(present.map((e) => e.savePath));
    for (const entry of present) {
      const time = dates.get(entry.savePath);
      // An older date is of a file that had the name before (the save dialog may replace one)
      if (time === undefined || time < entry.startTime || !entries.has(entry.id)) continue;
      entry.opened = true;
      entry.unseen = false;
      changed(entry.id, true);
    }
  })().finally(() => { checking = null; });
  return checking;
}

/** The entry as sent to pages, with the fields that are not saved. */
function snapshot(entry: DownloadEntry): DownloadEntry {
  const item = live.get(entry.id);
  const out: DownloadEntry = { ...entry };
  if (item && entry.state === 'progressing') out.speed = item.getCurrentBytesPerSecond();
  if (item && (entry.state === 'paused' || entry.state === 'interrupted')) out.canResume = item.canResume();
  if (entry.state === 'completed') out.missing = !fs.existsSync(entry.savePath);
  return out;
}

function sorted(): DownloadEntry[] {
  return [...entries.values()].sort((a, b) => b.startTime - a.startTime);
}

/** Drop the oldest finished entries past MAX_ENTRIES. */
function trim() {
  const finished = sorted().filter((e) => !live.has(e.id));
  for (const entry of finished.slice(Math.max(0, MAX_ENTRIES - (entries.size - finished.length)))) {
    removeEntry(entry.id);
  }
}

/* ────── Deltas, progress bar, file ────── */

/** `important`: a state change, sent at once and saved; otherwise only bytes moved. */
function changed(id: string, important: boolean) {
  dirty.add(id);
  removed.delete(id);
  if (important) {
    scheduleSave();
    flush();
  } else if (!flushTimer) {
    flushTimer = setTimeout(flush, FLUSH_MS);
  }
}

function removeEntry(id: string) {
  entries.delete(id);
  live.delete(id);
  dirty.delete(id);
  removed.add(id);
  scheduleSave();
  flush();
}

function flush() {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  const upsert = [...dirty]
    .map((id) => entries.get(id))
    .filter((e): e is DownloadEntry => !!e && listed(e))
    .map(snapshot);
  const remove = [...removed];
  dirty.clear();
  removed.clear();
  updateIndicators();
  if (upsert.length || remove.length) deps.broadcast({ upsert, remove });
}

/**
 * Overall progress of the running downloads on the Dock icon / taskbar button (>1 is
 * indeterminate), and the title bar's Downloads button (DownloadsIndicator).
 */
function updateIndicators() {
  const active = [...live.keys()]
    .map((id) => entries.get(id))
    .filter((e): e is DownloadEntry => !!e && listed(e) && isActive(e));
  let value = -1;
  if (active.length) {
    const sized = active.filter((e) => e.totalBytes > 0);
    const total = sized.reduce((sum, e) => sum + e.totalBytes, 0);
    const received = sized.reduce((sum, e) => sum + Math.min(e.receivedBytes, e.totalBytes), 0);
    value = sized.length ? received / total : 2;
  }
  const indicator: DownloadsIndicator = {
    // In steps of 1 %: the button's bar is a few pixels wide, and each change is a message to every strip
    progress: value >= 0 && value <= 1 ? Math.round(value * 100) / 100 : value,
    paused: active.length > 0 && active.every((e) => e.state === 'paused'),
    unseen: [...entries.values()].some((e) => e.unseen && e.state === 'completed' && !e.opened),
  };
  const json = JSON.stringify(indicator);
  if (json !== lastIndicator) {
    lastIndicator = json;
    deps.indicator(indicator);
  }
  if (value === lastProgress) return;
  lastProgress = value;
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.setProgressBar(value);
  }
}

function scheduleSave() {
  if (quitting) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(save, SAVE_MS);
}

function save() {
  saveTimer = null;
  if (quitting) return;
  try {
    writeFileAtomic(listFile(), JSON.stringify(sorted().filter(listed)));
  } catch (err) {
    console.error('[Downloads] Failed to save the list:', err);
  }
}

function load() {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(listFile(), 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[Downloads] Failed to load the list:', err);
    return;
  }
  if (!Array.isArray(raw)) return;
  for (const e of raw.slice(0, MAX_ENTRIES)) {
    if (!e || typeof e.id !== 'string' || typeof e.url !== 'string' || typeof e.savePath !== 'string') continue;
    // Running at the last quit: the quit cancelled it
    const state: DownloadState = STATES.includes(e.state) && e.state !== 'progressing' && e.state !== 'paused'
      ? e.state
      : 'interrupted';
    entries.set(e.id, {
      id: e.id,
      url: e.url,
      filename: typeof e.filename === 'string' ? e.filename : path.basename(e.savePath),
      savePath: e.savePath,
      mimeType: typeof e.mimeType === 'string' ? e.mimeType : '',
      totalBytes: Number(e.totalBytes) || 0,
      receivedBytes: Number(e.receivedBytes) || 0,
      state,
      startTime: Number(e.startTime) || 0,
      endTime: typeof e.endTime === 'number' ? e.endTime : undefined,
      opened: e.opened === true || undefined,
      unseen: e.unseen === true || undefined,
    });
  }
}
