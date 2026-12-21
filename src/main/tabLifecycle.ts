import { ipcMain, powerMonitor, webContents, WebContents } from 'electron';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import type { TabManager } from './TabManager';

/*
 * What happens to tabs you are not looking at: they freeze, sleep and get archived, each after
 * its own time, all set in browser://settings → Performance.
 *
 * Electron 45 does none of this by itself: its binary carries none of Chrome's discarding
 * (TabLifecycleUnit, PageDiscardingHelper), and a page left hidden was neither frozen nor
 * discarded in 7.5 minutes of testing. A hidden tab only runs throttled
 * (TabManager.syncTabVisibility), as measured: chained timers once a second, then once a minute
 * (Blink's intensive wake-up throttling), after 5 minutes hidden for a page shown 15 s first, after
 * about 1 minute for one loaded hidden or shown only 2.5 s (the rule behind it not looked up).
 * Event callbacks are not throttled: a hidden page answered server-sent events at once.
 *
 * - Freeze (`tabFreeze`: off, on battery power, always; after `tabFreezeAfterMinutes`): the page
 *   stops running, keeps its memory and wakes at once. CDP's Page.setWebLifecycleState through the
 *   tab's own debugger, attached only for the command: the page stays frozen after detaching, and
 *   showing its view thaws it (both tested). A frozen page holding a Web Lock blocks the same lock
 *   in its site's other tabs (tested; IndexedDB was not blocked), so a page holding or waiting for
 *   one is not frozen (src/preload/tabLifecycle.ts asks `navigator.locks.query()`), and frozen pages
 *   thaw while another tab of their origin is on screen (pageOnScreen) and do not freeze again
 *   until none is.
 * - Sleep (`tabSleepAfterMinutes`, 0: never): the page is closed and gives its memory back, as in
 *   Chrome's Memory Saver. TabManager.sleepTab keeps the tab's place, title, icon and history with
 *   page state (scroll position, form values), as the session does, and switching to it loads it
 *   again through initTabView's restore path. With `tabSleepOnMemoryPressure`, sooner while the
 *   system is short of memory: under 'warn' after `tabSleepWarnAfterMinutes` at most, under
 *   'critical' the tab unseen longest, one every CRITICAL_SWEEP_MS, after CRITICAL_AFTER_MS.
 * - Archive (`tabArchiveAfterHours`, 0: never), as Arc does: the tab is closed into the archive of
 *   tabArchive.ts, which Cmd+P searches. Counted from when it was last on screen, across restarts
 *   (TabData.lastSeenAt is saved in the session).
 *
 * Never, whatever the memory (`blocker`):
 * - a tab on screen, waiting to come in front, kept awake (TabManager.setKeepAwake) or shared
 *   with an agent (its view is visible); a pinned tab is never archived, but may freeze and sleep;
 * - a site in `tabExemptSites` (host, subdomains included);
 * - with its page loaded: one playing sound, or that did in the last `tabKeepAwakeAudioMinutes`
 *   (muted too); one granted the camera or microphone since its page loaded (noteMediaCapture);
 *   one with DevTools open; a popup less than OPENER_LINK_MS old whose opener is still open, and
 *   that opener (`window.opener` and postMessage, which sign-in and payment use).
 * Not by the time, though under critical memory pressure yes:
 * - with `tabKeepAwakeBackgroundActivity`, a page that changed its title or icon while hidden, as
 *   mail and chat do with an unread count;
 * - with `tabKeepAwakeUnsavedInput`, a page holding text typed and not sent (not to sleep or
 *   archive: freezing keeps it). Chromium keeps a field's value in the page state a few seconds
 *   after typing, and a <textarea> of the page's HTML got it back on waking (tested), but not a rich
 *   editor's text (contenteditable), and a web app that renders its fields with script may clear
 *   them (not tested).
 *
 * Not covered: iframes' typed text (the preload runs in the main frame only). Extensions see a
 * sleeping or archived tab closed (chrome.tabs.onRemoved), and a new tab when it wakes: their tab
 * id is the webContents id. `document.wasDiscarded` stays false after waking.
 */

const SWEEP_MS = 60_000;
const PRESSURE_POLL_MS = 10_000;
const CRITICAL_SWEEP_MS = 10_000;
/** Under 'critical' pressure: not a tab just switched away from. */
const CRITICAL_AFTER_MS = 60_000;
/** How long a popup and its opener keep each other awake: a sign-in or payment is over by then. */
const OPENER_LINK_MS = 60 * 60_000;
/** A title or icon change this soon after loading or hiding is the page settling, not news. */
const SETTLE_MS = 30_000;
/** How long a page has to answer src/preload/tabLifecycle.ts; no answer counts as yes. */
const ASK_TIMEOUT_MS = 2_000;

export type MemoryPressure = 'normal' | 'warn' | 'critical';
export type FreezeMode = 'off' | 'battery' | 'always';

/** This module's settings, as main.ts and Settings.tsx default them. */
interface LifecycleSettings {
  sleepAfterMs: number;
  sleepOnPressure: boolean;
  sleepWarnAfterMs: number;
  freeze: FreezeMode;
  freezeAfterMs: number;
  archiveAfterMs: number;
  audioMs: number;
  backgroundActivity: boolean;
  unsavedInput: boolean;
  exemptSites: string[];
}

/** A tab that is not on screen (TabManager.lifecycleCandidates). */
export interface LifecycleCandidate {
  id: string;
  url: string;
  /** Its page, while loaded; none for a sleeping tab. */
  wc?: WebContents;
  /** When it was last on screen. */
  lastSeenAt: number;
  /** Pinned (TabData.pinned): it may freeze and sleep, but is never archived. */
  pinned?: boolean;
}

export interface TabLifecycleHost {
  managers(): Iterable<TabManager>;
  settings(): Record<string, any>;
}

interface PageInfo {
  /** Last time it started or stopped playing sound. */
  audioAt: number;
  /** Camera or microphone granted since its page loaded. */
  capture: boolean;
  /** Last change of title or icon that was not the page loading. */
  activityAt: number;
  loadedAt: number;
  /** When its tab view was made. */
  createdAt: number;
  /** Frozen by us; what it said about typed text before (a frozen page cannot answer). */
  frozen?: { unsavedInput: boolean };
}

type Purpose = 'freeze' | 'sleep' | 'archive';
type Candidate = LifecycleCandidate & { manager: TabManager };

let host: TabLifecycleHost | null = null;
let pressure: MemoryPressure = 'normal';
let sweeping = false;
let lastSweep = 0;
const pages = new WeakMap<WebContents, PageInfo>();
const frozenPages = new Set<WebContents>();

function info(wc: WebContents): PageInfo {
  let i = pages.get(wc);
  if (!i) pages.set(wc, (i = { audioAt: 0, capture: false, activityAt: 0, loadedAt: Date.now(), createdAt: Date.now() }));
  return i;
}

function settings(): LifecycleSettings {
  const s = host?.settings() ?? {};
  const num = (key: string, fallback: number) => (Number.isFinite(Number(s[key])) ? Math.max(0, Number(s[key])) : fallback);
  const minutes = 60_000;
  return {
    sleepAfterMs: num('tabSleepAfterMinutes', 60) * minutes,
    sleepOnPressure: s.tabSleepOnMemoryPressure !== false,
    sleepWarnAfterMs: num('tabSleepWarnAfterMinutes', 15) * minutes,
    freeze: s.tabFreeze === 'battery' || s.tabFreeze === 'always' ? s.tabFreeze : 'off',
    freezeAfterMs: num('tabFreezeAfterMinutes', 10) * minutes,
    archiveAfterMs: num('tabArchiveAfterHours', 0) * 60 * minutes,
    audioMs: num('tabKeepAwakeAudioMinutes', 5) * minutes,
    backgroundActivity: s.tabKeepAwakeBackgroundActivity !== false,
    unsavedInput: s.tabKeepAwakeUnsavedInput !== false,
    exemptSites: Array.isArray(s.tabExemptSites) ? s.tabExemptSites.map(String) : [],
  };
}

/** Follow a tab's page for what keeps it awake. Called by TabManager.initTabView for every tab. */
export function watchTabForLifecycle(wc: WebContents) {
  const i = info(wc);
  wc.on('audio-state-changed', () => { i.audioAt = Date.now(); });
  wc.on('did-stop-loading', () => { i.loadedAt = Date.now(); });
  // A new document: what the previous one was granted or did no longer counts.
  wc.on('did-navigate', () => {
    i.capture = false;
    i.activityAt = 0;
    i.loadedAt = Date.now();
  });
  const activity = () => {
    if (!wc.isLoading() && Date.now() - i.loadedAt > SETTLE_MS) i.activityAt = Date.now();
  };
  wc.on('page-title-updated', activity);
  wc.on('page-favicon-updated', activity);
  wc.once('destroyed', () => frozenPages.delete(wc));
}

/** The page was granted the camera or microphone (sitePermissions.ts): it stays awake until it navigates. */
export function noteMediaCapture(wc: WebContents) {
  info(wc).capture = true;
}

/* ────── Memory pressure ────── */

function readPressure(): Promise<MemoryPressure> {
  return new Promise((resolve) => {
    if (process.platform === 'darwin') {
      // The kernel's own level, as Activity Monitor's graph shows it: 1 normal, 2 warn, 4 critical.
      execFile('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], (err, out) => {
        const level = err ? 1 : Number(String(out).trim());
        resolve(level >= 4 ? 'critical' : level >= 2 ? 'warn' : 'normal');
      });
      return;
    }
    // Elsewhere the share of memory still available (untested).
    const byShare = (available: number, total: number): MemoryPressure =>
      available < total * 0.05 ? 'critical' : available < total * 0.15 ? 'warn' : 'normal';
    if (process.platform === 'linux') {
      fs.readFile('/proc/meminfo', 'utf-8', (err, text) => {
        const kb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text ?? '')?.[1]);
        const available = kb('MemAvailable');
        const total = kb('MemTotal');
        resolve(err || !available || !total ? 'normal' : byShare(available, total));
      });
      return;
    }
    resolve(byShare(os.freemem(), os.totalmem()));
  });
}

async function pollPressure() {
  const before = pressure;
  pressure = await readPressure();
  if (pressure !== before) console.log(`[TabLifecycle] Memory pressure: ${pressure}`);
  const due = Date.now() - lastSweep >= (pressure === 'critical' ? CRITICAL_SWEEP_MS : SWEEP_MS);
  if (due || (pressure !== 'normal' && pressure !== before)) void sweep();
}

/* ────── Asking the page (src/preload/tabLifecycle.ts) ────── */

type Question = 'unsaved-input' | 'web-locks';

let nextAsk = 0;
const asks = new Map<number, { wc: WebContents; resolve: (yes: boolean) => void }>();

ipcMain.on('tab:lifecycle-answer', (event, id: number, yes: boolean) => {
  const ask = asks.get(id);
  if (ask && ask.wc === event.sender) ask.resolve(yes === true);
});

/** Ask the page's preload; no answer in ASK_TIMEOUT_MS counts as yes, the careful answer to both. */
function ask(wc: WebContents, question: Question): Promise<boolean> {
  return new Promise((resolve) => {
    const id = ++nextAsk;
    const done = (yes: boolean) => {
      clearTimeout(timer);
      asks.delete(id);
      resolve(yes);
    };
    const timer = setTimeout(() => done(true), ASK_TIMEOUT_MS);
    asks.set(id, { wc, resolve: done });
    wc.send('tab:lifecycle-ask', id, question);
  });
}

/** Whether the page holds text typed and not sent; a frozen page answered before it froze. */
async function holdsUnsavedInput(wc: WebContents): Promise<boolean> {
  const frozen = info(wc).frozen;
  return frozen ? frozen.unsavedInput : ask(wc, 'unsaved-input');
}

/* ────── What keeps a tab as it is ────── */

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

/** `tabExemptSites` entries as hosts: "https://www.example.com/x" → "example.com". */
function isExempt(url: string, sites: string[]): boolean {
  const h = hostOf(url);
  if (!h) return false;
  return sites.some((entry) => {
    const site = entry.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/^www\./, '');
    return site !== '' && (h === site || h.endsWith(`.${site}`));
  });
}

function contentsOf(frame: Electron.WebFrameMain | null): WebContents | undefined {
  if (!frame) return undefined;
  try {
    return webContents.fromFrame(frame);
  } catch {
    return undefined;
  }
}

/** A recent popup whose opener is open, or the opener of one. */
function linkedByOpener(wc: WebContents): boolean {
  const recent = (popup: WebContents) => Date.now() - info(popup).createdAt < OPENER_LINK_MS;
  const opener = contentsOf(wc.opener);
  if (opener && !opener.isDestroyed() && recent(wc)) return true;
  return webContents.getAllWebContents().some((other) =>
    other !== wc && !other.isDestroyed() && contentsOf(other.opener) === wc && recent(other));
}

/**
 * Why the tab may not be frozen, put to sleep or archived now, or null. `byTime`: what only the
 * timeouts respect, not critical memory pressure or Put Other Tabs to Sleep (background activity).
 */
async function blocker(c: LifecycleCandidate, purpose: Purpose, byTime: boolean, s: LifecycleSettings): Promise<string | null> {
  if (purpose === 'archive' && c.pinned) return 'pinned';
  if (isExempt(c.url, s.exemptSites)) return 'exempt site';
  const { wc } = c;
  if (!wc) return null; // asleep: nothing runs
  if (wc.isDestroyed()) return 'gone';
  const i = info(wc);
  if (wc.isCurrentlyAudible() || Date.now() - i.audioAt < s.audioMs) return 'audio';
  if (i.capture) return 'camera or microphone';
  if (wc.isDevToolsOpened()) return 'DevTools';
  if (linkedByOpener(wc)) return 'opener';
  if (byTime && s.backgroundActivity && i.activityAt > c.lastSeenAt + SETTLE_MS) return 'background activity';
  if (purpose === 'freeze') {
    if (wc.isLoading() || wc.isCrashed()) return 'loading';
    // What a tab of its site on screen may wait for (pageOnScreen thawed it for that)
    if (shownOrigins().has(originOf(c.url))) return 'its site on screen';
    if (await ask(wc, 'web-locks')) return 'web locks';
    return null;
  }
  // browser:// pages keep nothing typed: settings save at once.
  if (s.unsavedInput && !c.url.startsWith('browser://') && !wc.isCrashed() && (await holdsUnsavedInput(wc))) return 'unsaved input';
  return null;
}

/* ────── Freezing ────── */

async function setLifecycleState(wc: WebContents, state: 'frozen' | 'active'): Promise<boolean> {
  // An agent's session (agentTools.ts) has the debugger: leave the page alone.
  if (wc.isDestroyed() || wc.debugger.isAttached()) return false;
  try {
    wc.debugger.attach('1.3');
    await wc.debugger.sendCommand('Page.setWebLifecycleState', { state });
    return true;
  } catch (err) {
    console.error(`[TabLifecycle] ${state} failed:`, err);
    return false;
  } finally {
    try { wc.debugger.detach(); } catch {}
  }
}

async function freeze(c: Candidate): Promise<boolean> {
  const wc = c.wc!;
  const unsavedInput = await ask(wc, 'unsaved-input');
  if (!(await setLifecycleState(wc, 'frozen'))) return false;
  info(wc).frozen = { unsavedInput };
  frozenPages.add(wc);
  console.log(`[TabLifecycle] ${c.id} (${hostOf(c.url) || c.url}) frozen`);
  return true;
}

async function thaw(wc: WebContents) {
  if (!frozenPages.delete(wc)) return;
  info(wc).frozen = undefined;
  await setLifecycleState(wc, 'active');
}

function thawAll() {
  for (const wc of [...frozenPages]) void thaw(wc);
}

/**
 * A tab's view is shown (TabManager.syncTabVisibility). Showing thaws its own page; a frozen tab
 * of the same origin thaws too, in case it holds what this one waits for (a lock, a connection).
 */
export function pageOnScreen(wc: WebContents) {
  if (frozenPages.size === 0 || wc.isDestroyed()) return;
  if (frozenPages.delete(wc)) info(wc).frozen = undefined;
  const origin = originOf(wc.getURL());
  if (!origin || origin === 'null') return;
  for (const other of [...frozenPages]) {
    if (!other.isDestroyed() && originOf(other.getURL()) === origin) void thaw(other);
  }
}

/** Origins of the tabs shown in any window. */
function shownOrigins(): Set<string> {
  const origins = new Set<string>();
  for (const manager of host?.managers() ?? []) {
    for (const url of manager.shownTabUrls()) origins.add(originOf(url));
  }
  return origins;
}

function freezeAllowed(s: LifecycleSettings): boolean {
  return s.freeze === 'always' || (s.freeze === 'battery' && powerMonitor.isOnBatteryPower());
}

/* ────── Sweeps ────── */

function candidates(): Candidate[] {
  if (!host) return [];
  const all: Candidate[] = [];
  for (const manager of host.managers()) {
    for (const c of manager.lifecycleCandidates()) all.push({ ...c, manager });
  }
  // Unseen longest first.
  return all.sort((a, b) => a.lastSeenAt - b.lastSeenAt);
}

function logged(c: Candidate, what: string, why: string) {
  console.log(`[TabLifecycle] ${c.id} (${hostOf(c.url) || c.url}) ${what}: ${why}`);
}

async function trySleep(c: Candidate, byTime: boolean, why: string, s: LifecycleSettings): Promise<boolean> {
  if (!c.wc || (await blocker(c, 'sleep', byTime, s))) return false;
  const slept = c.manager.sleepTab(c.id);
  if (slept) logged(c, 'asleep', why);
  return slept;
}

async function sweep() {
  if (!host || sweeping) return;
  sweeping = true;
  lastSweep = Date.now();
  try {
    const s = settings();
    const level = s.sleepOnPressure ? pressure : 'normal';
    let sleepAfter = s.sleepAfterMs > 0 ? s.sleepAfterMs : Infinity;
    if (level === 'warn' && s.sleepWarnAfterMs > 0) sleepAfter = Math.min(sleepAfter, s.sleepWarnAfterMs);
    const unseen = (c: Candidate) => Date.now() - c.lastSeenAt;

    // Archive first: what is archived need not sleep.
    if (s.archiveAfterMs > 0) {
      for (const c of candidates()) {
        if (unseen(c) < s.archiveAfterMs) break;
        if (await blocker(c, 'archive', true, s)) continue;
        if (c.manager.archiveTab(c.id)) logged(c, 'archived', 'unseen');
      }
    }

    let sleptAny = false;
    for (const c of candidates()) {
      if (unseen(c) < sleepAfter) break;
      if (await trySleep(c, true, level === 'warn' ? 'memory pressure' : 'unseen', s)) sleptAny = true;
    }
    // Short of memory: the tab unseen longest goes, one a sweep, even if it shows activity.
    if (level === 'critical' && !sleptAny) {
      for (const c of candidates()) {
        if (unseen(c) < CRITICAL_AFTER_MS) break;
        if (await trySleep(c, false, 'critical memory pressure', s)) break;
      }
    }

    if (freezeAllowed(s) && s.freezeAfterMs > 0) {
      for (const c of candidates()) {
        if (unseen(c) < s.freezeAfterMs) break;
        if (!c.wc || frozenPages.has(c.wc) || (await blocker(c, 'freeze', true, s))) continue;
        await freeze(c);
      }
    }
  } catch (err) {
    console.error('[TabLifecycle] Sweep failed:', err);
  } finally {
    sweeping = false;
  }
}

/** Put every other tab of the window to sleep that may sleep now (command `tab.sleepOthers`). */
export async function sleepOtherTabs(manager: TabManager): Promise<number> {
  const s = settings();
  let count = 0;
  for (const c of manager.lifecycleCandidates()) {
    if (await trySleep({ ...c, manager }, false, 'asked', s)) count++;
  }
  return count;
}

/** What keeps a tab awake (`blocker`), as Put to Sleep's notice says it. */
const WHY_AWAKE: Record<string, string> = {
  'exempt site': 'Its site is never put to sleep (Settings → Performance)',
  audio: 'It plays sound, or did a moment ago',
  'camera or microphone': 'It was given the camera or microphone',
  DevTools: 'Its DevTools are open',
  opener: 'It opened a page that is still open, or was opened by one',
  'unsaved input': 'It holds text typed and not sent',
};

/**
 * Put to Sleep in a tab's menu in the switcher: the tab sleeps now if Put Other Tabs to Sleep
 * would let it. Null once it is asleep, else why it is not.
 */
export async function sleepTabNow(manager: TabManager, id: string): Promise<string | null> {
  const c = manager.lifecycleCandidates().find((t) => t.id === id);
  if (!c) return manager.hasTab(id) ? 'It is on screen, kept awake or shared with agents' : null;
  if (!c.wc) return null; // asleep already
  const why = await blocker(c, 'sleep', false, settings());
  if (why) return WHY_AWAKE[why] ?? why;
  if (!manager.sleepTab(id)) return 'It is on screen';
  logged({ ...c, manager }, 'asleep', 'asked');
  return null;
}

/** A `tab…` setting changed (main.ts applySetting): thaw what may no longer be frozen, and look again. */
export function tabLifecycleSettingsChanged() {
  if (!freezeAllowed(settings())) thawAll();
  setTimeout(() => void sweep(), 1000);
}

/** Start the timers. Call once, after the app is ready and the settings are loaded. */
export function setupTabLifecycle(h: TabLifecycleHost) {
  host = h;
  powerMonitor.on('on-ac', () => {
    if (settings().freeze === 'battery') thawAll();
  });
  void pollPressure();
  setInterval(() => void pollPressure(), PRESSURE_POLL_MS);
}
