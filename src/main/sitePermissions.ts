import { app, BrowserWindow, dialog, session, type WebContents } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { writeFileAtomic } from './writeFileAtomic';
import { noteMediaCapture } from './tabLifecycle';

/*
 * Site permissions: camera, microphone, location and the rest.
 *
 * With no handlers Electron grants every permission to every page without asking
 * (electron_permission_manager.cc, RequestPermissionsWithDetails). Electron has no
 * prompt UI of its own, so the prompt is a native message box on the tab's window.
 *
 * Decisions are keyed by the top-level site, as in Chrome: a cross-origin iframe
 * that the page let in with `allow="camera"` asks on behalf of the page.
 */

export type Decision = 'allow' | 'block';

/** One stored decision, as the Settings page shows it. */
export interface SitePermissionEntry {
  origin: string;
  key: string;
  title: string;
  decision: Decision;
  /** false: decided with "Remember" unchecked, forgotten on quit. */
  remembered: boolean;
}

/** Granted to every site without asking. */
const ALWAYS_ALLOW = new Set<string>([
  'fullscreen',
  'pointerLock',
  'keyboardLock',
  'clipboard-sanitized-write',
  'screen-wake-lock',
  'sensors',
  'persistent-storage',
  'background-sync',
  'background-fetch',
  'payment-handler',
  'mediaKeySystem',
  'storage-access',
  'top-level-storage-access',
  // File System Access: the user picks the file or folder in the system dialog first.
  // Must stay allowed in the check handler too: once a check handler exists, Electron
  // takes the status of every picked file from it, and `false` breaks reading them
  // (shell/browser/file_system_access/file_system_access_permission_context.cc, GetStatus).
  'fileSystem',
  // Screen sharing (getDisplayMedia): the picker in displayCapture.ts is the consent, as in Chrome.
  'display-capture',
]);

/** Permissions that prompt, mapped to the key their decision is stored under. */
const ASK: Record<string, string> = {
  geolocation: 'geolocation',
  'geolocation-approximate': 'geolocation',
  notifications: 'notifications',
  'clipboard-read': 'clipboard-read',
  midi: 'midi',
  midiSysex: 'midi',
  'local-network': 'local-network',
  'local-network-access': 'local-network',
  'loopback-network': 'local-network',
  'idle-detection': 'idle-detection',
  'window-management': 'window-management',
  'local-fonts': 'local-fonts',
};
// Also prompting, with keys built from the request: 'media' → 'camera' / 'microphone',
// 'openExternal' → 'openExternal:<scheme>'. Every other permission is blocked.

/** Stored key → [title for Settings, what the site "wants to …" in the prompt]. */
const KEY_TEXT: Record<string, [string, string]> = {
  camera: ['Camera', 'use your camera'],
  microphone: ['Microphone', 'use your microphone'],
  geolocation: ['Location', 'know your location'],
  notifications: ['Notifications', 'show notifications'],
  'clipboard-read': ['Clipboard', 'see text and images you copy'],
  midi: ['MIDI devices', 'use your MIDI devices'],
  'local-network': ['Local network', 'access devices on your local network'],
  'idle-detection': ['Idle detection', 'know when you are using this device'],
  'window-management': ['Window management', 'manage windows on all your displays'],
  'local-fonts': ['Fonts', 'use fonts installed on your computer'],
};

const OPEN_EXTERNAL = 'openExternal:';

/**
 * Permissions of ALWAYS_ALLOW a site may be refused on browser://site-settings, and the key that
 * refusal is stored under. Not `fileSystem` (see ALWAYS_ALLOW) nor clipboard writes.
 */
const BLOCKABLE: Record<string, string> = {
  sensors: 'sensors',
  'background-sync': 'background-sync',
  'background-fetch': 'background-sync',
  'payment-handler': 'payment-handler',
  'storage-access': 'storage-access',
  'top-level-storage-access': 'storage-access',
  'persistent-storage': 'persistent-storage',
  'screen-wake-lock': 'screen-wake-lock',
  pointerLock: 'pointerLock',
  keyboardLock: 'keyboardLock',
  fullscreen: 'fullscreen',
  mediaKeySystem: 'mediaKeySystem',
  'display-capture': 'display-capture',
};

/** Pages that never prompt: extensions (their permissions were shown at install) and DevTools. */
const TRUSTED_PROTOCOLS = new Set(['chrome-extension:', 'devtools:']);

function keyTitle(key: string): string {
  if (key.startsWith(OPEN_EXTERNAL)) return `Open ${key.slice(OPEN_EXTERNAL.length)}: links`;
  return KEY_TEXT[key]?.[0] ?? CATALOG.find((entry) => entry.key === key)?.title ?? key;
}

function keyWants(key: string): string {
  if (key.startsWith(OPEN_EXTERNAL)) return `open “${key.slice(OPEN_EXTERNAL.length)}:” links in another app`;
  return KEY_TEXT[key]?.[1] ?? `use “${key}”`;
}

/* ────── Storage ────── */

type DecisionMap = Record<string, Record<string, Decision>>;

const FILE = path.join(app.getPath('userData'), 'site-permissions.json');
let remembered: DecisionMap = load();
/** Decisions made with "Remember" unchecked: they last until quit. */
const untilQuit: DecisionMap = {};

function load(): DecisionMap {
  try {
    if (fs.existsSync(FILE)) return JSON.parse(fs.readFileSync(FILE, 'utf-8'));
  } catch (err) {
    console.error('[Permissions] Failed to load site permissions:', err);
  }
  return {};
}

function save() {
  try {
    writeFileAtomic(FILE, JSON.stringify(remembered, null, 2));
  } catch (err) {
    console.error('[Permissions] Failed to save site permissions:', err);
  }
}

function lookup(origin: string, key: string): Decision | undefined {
  return untilQuit[origin]?.[key] ?? remembered[origin]?.[key];
}

function forget(map: DecisionMap, origin: string, key: string) {
  if (!map[origin]) return;
  delete map[origin][key];
  if (Object.keys(map[origin]).length === 0) delete map[origin];
}

function record(origin: string, key: string, decision: Decision, remember: boolean) {
  const target = remember ? remembered : untilQuit;
  forget(remember ? untilQuit : remembered, origin, key);
  (target[origin] ??= {})[key] = decision;
}

/* ────── Site of a request ────── */

/** Origin of a URL; `file://` for local files; null for other opaque origins (data:, about:blank). */
function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.origin !== 'null') return u.origin;
    return u.protocol === 'file:' ? 'file://' : null;
  } catch {
    return null;
  }
}

/** The top-level site: the page loaded in the webContents, else the requester (service workers). */
function siteOf(wc: WebContents | null, fallbackUrl?: string): string | null {
  const url = wc && !wc.isDestroyed() ? wc.getURL() : '';
  return originOf(url) ?? originOf(fallbackUrl);
}

function isTrusted(site: string): boolean {
  try {
    return TRUSTED_PROTOCOLS.has(new URL(site).protocol);
  } catch {
    return false;
  }
}

/** Stored keys a request needs; empty when the permission is always blocked. */
function keysFor(permission: string, details: { mediaTypes?: string[]; mediaType?: string; externalURL?: string }): string[] {
  if (permission === 'media') {
    const types = details.mediaTypes ?? (details.mediaType ? [details.mediaType] : []);
    const keys = [
      ...(types.includes('video') ? ['camera'] : []),
      ...(types.includes('audio') ? ['microphone'] : []),
    ];
    return keys.length > 0 ? keys : ['camera', 'microphone'];
  }
  if (permission === 'openExternal') {
    try {
      const scheme = new URL(details.externalURL ?? '').protocol.replace(/:$/, '');
      return scheme ? [OPEN_EXTERNAL + scheme] : [];
    } catch {
      return [];
    }
  }
  return ASK[permission] ? [ASK[permission]] : [];
}

/* ────── Prompt ────── */

export interface SitePermissionsHost {
  /** The window a tab's webContents belongs to, also for tabs not on screen. */
  windowFor: (wc: WebContents) => BrowserWindow | undefined;
  /** Called after any decision changes, to refresh an open Settings page. */
  onChange: () => void;
}

let host: SitePermissionsHost;
/** One prompt at a time; identical requests (same site and keys) share it. */
let promptQueue: Promise<unknown> = Promise.resolve();
const pendingPrompts = new Map<string, Promise<boolean>>();

function joinWants(keys: string[]): string {
  const parts = keys.includes('camera') && keys.includes('microphone')
    ? ['use your camera and microphone', ...keys.filter((k) => k !== 'camera' && k !== 'microphone').map(keyWants)]
    : keys.map(keyWants);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
}

function displayName(site: string): string {
  return site === 'file://' ? 'A local file' : new URL(site).host;
}

/** Undecided keys of a request, or a verdict when nothing is left to ask. */
function evaluate(site: string, keys: string[]): boolean | string[] {
  const decisions = keys.map((k) => lookup(site, k));
  if (decisions.includes('block')) return false;
  const undecided = keys.filter((_, i) => decisions[i] === undefined);
  return undecided.length === 0 ? true : undecided;
}

function prompt(wc: WebContents, site: string, keys: string[], details: Record<string, any>): Promise<boolean> {
  const id = `${site}|${keys.join(',')}`;
  const pending = pendingPrompts.get(id);
  if (pending) return pending;

  const result = promptQueue.then(async () => {
    // An earlier prompt may have decided these keys already.
    const state = evaluate(site, keys);
    if (typeof state === 'boolean') return state;
    if (wc.isDestroyed()) return false;

    const lines: string[] = [];
    const frame = originOf(details.requestingUrl);
    if (details.isMainFrame === false && frame && frame !== site) {
      lines.push(`Asked by ${new URL(frame).host}, embedded in this page.`);
    }
    if (details.externalURL) {
      const url = String(details.externalURL);
      lines.push(url.length > 200 ? `${url.slice(0, 200)}…` : url);
    }

    const options: Electron.MessageBoxOptions = {
      type: 'question',
      message: `${displayName(site)} wants to ${joinWants(state)}`,
      detail: lines.join('\n') || undefined,
      // Block is the default: a prompt can appear while you type in the page.
      buttons: ['Allow', 'Block'],
      defaultId: 1,
      cancelId: 1,
      checkboxLabel: 'Remember for this site',
      checkboxChecked: true,
    };
    const win = host.windowFor(wc);
    const { response, checkboxChecked } = win
      ? await dialog.showMessageBox(win, options)
      : await dialog.showMessageBox(options);

    const decision: Decision = response === 0 ? 'allow' : 'block';
    for (const key of state) record(site, key, decision, checkboxChecked);
    if (checkboxChecked) save();
    host.onChange();
    return decision === 'allow';
  });

  const settled = result.catch((err) => {
    console.error('[Permissions] Prompt failed:', err);
    return false;
  });
  promptQueue = settled;
  pendingPrompts.set(id, settled);
  void settled.finally(() => pendingPrompts.delete(id));
  return settled;
}

/* ────── Handlers ────── */

/** An ALWAYS_ALLOW permission the site was refused on browser://site-settings. */
function refused(site: string, permission: string): boolean {
  const key = BLOCKABLE[permission];
  return key !== undefined && lookup(site, key) === 'block';
}

async function decideRequest(wc: WebContents, permission: string, details: Record<string, any>): Promise<boolean> {
  const site = siteOf(wc, details.requestingUrl);
  if (!site) return false;
  if (isTrusted(site)) return true;
  if (ALWAYS_ALLOW.has(permission)) return !refused(site, permission);

  const keys = keysFor(permission, details);
  if (keys.length === 0) return false;
  const state = evaluate(site, keys);
  return typeof state === 'boolean' ? state : prompt(wc, site, keys, details);
}

function decideCheck(wc: WebContents | null, permission: string, requestingOrigin: string, details: Record<string, any>): boolean {
  const site = siteOf(wc, details.requestingUrl ?? requestingOrigin);
  if (!site) return false;
  if (isTrusted(site)) return true;
  if (ALWAYS_ALLOW.has(permission)) return !refused(site, permission);

  // An undecided permission reads as denied: Electron's check is a boolean, there is
  // no "prompt" state. The request path still asks (see decideRequest).
  const keys = keysFor(permission, details);
  if (permission === 'media' && (details.mediaType ?? 'unknown') === 'unknown') {
    return keys.some((k) => lookup(site, k) === 'allow');
  }
  return keys.length > 0 && keys.every((k) => lookup(site, k) === 'allow');
}

/** Install the handlers on the default session. Call before any tab is created. */
export function setupSitePermissions(h: SitePermissionsHost) {
  host = h;
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    decideRequest(wc, permission, details as Record<string, any>).then((allowed) => {
      // A page using the camera or microphone does not freeze, sleep or get archived (tabLifecycle.ts).
      if (allowed && permission === 'media' && !wc.isDestroyed()) noteMediaCapture(wc);
      callback(allowed);
    }, (err) => {
      console.error(`[Permissions] ${permission} request failed:`, err);
      callback(false);
    });
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) =>
    decideCheck(wc, permission, requestingOrigin, details as Record<string, any>)
  );
}

/* ────── Settings page ────── */

export function listSitePermissions(): SitePermissionEntry[] {
  const entries: SitePermissionEntry[] = [];
  const origins = new Set([...Object.keys(remembered), ...Object.keys(untilQuit)]);
  for (const origin of origins) {
    const keys = new Set([...Object.keys(remembered[origin] ?? {}), ...Object.keys(untilQuit[origin] ?? {})]);
    for (const key of keys) {
      const temporary = untilQuit[origin]?.[key];
      entries.push({
        origin,
        key,
        title: keyTitle(key),
        decision: (temporary ?? remembered[origin][key]),
        remembered: temporary === undefined,
      });
    }
  }
  return entries.sort((a, b) => a.origin.localeCompare(b.origin) || a.title.localeCompare(b.title));
}

/** Change a decision from Settings (it is then remembered), or forget it with `null`. */
export function setSitePermission(origin: string, key: string, decision: Decision | null) {
  if (decision === 'allow' || decision === 'block') {
    record(origin, key, decision, true);
  } else {
    forget(remembered, origin, key);
    forget(untilQuit, origin, key);
  }
  save();
  host.onChange();
}

export function clearSitePermissions() {
  remembered = {};
  for (const origin of Object.keys(untilQuit)) delete untilQuit[origin];
  save();
  host.onChange();
}

/* ────── browser://site-settings ────── */

/** What a site gets without a decision. */
export type PermissionDefault = 'ask' | 'allow' | 'block';

/** One permission of one site, as browser://site-settings lists it. */
export interface SitePermissionRow {
  key: string;
  title: string;
  /** What it lets the site do. */
  description: string;
  /** What the site gets without a decision. */
  default: PermissionDefault;
  /** The decisions the user may make instead of the default; none: it cannot be changed. */
  choices: Decision[];
  decision: Decision | null;
  /** false: decided with "Remember" unchecked, forgotten on quit. */
  remembered: boolean;
}

type CatalogEntry = Pick<SitePermissionRow, 'key' | 'title' | 'description' | 'default' | 'choices'>;

/** A permission that asks (ASK): Allow or Block it ahead. */
const asks = (key: string, description: string): CatalogEntry =>
  ({ key, title: KEY_TEXT[key][0], description, default: 'ask', choices: ['allow', 'block'] });
/** Granted without asking (ALWAYS_ALLOW, BLOCKABLE): Block only. */
const granted = (key: string, title: string, description: string): CatalogEntry =>
  ({ key, title, description, default: 'allow', choices: ['block'] });
/** Neither asked nor changeable. */
const fixed = (key: string, title: string, description: string, value: PermissionDefault): CatalogEntry =>
  ({ key, title, description, default: value, choices: [] });

/** Every permission a site can ask for, in the order of Chrome's site details. */
const CATALOG: CatalogEntry[] = [
  asks('geolocation', 'Know where you are'),
  asks('camera', 'Use your camera'),
  asks('microphone', 'Use your microphone'),
  granted('sensors', 'Motion sensors', 'Use the motion and light sensors of your device'),
  asks('notifications', 'Show notifications'),
  granted('background-sync', 'Background sync', 'Finish sending and downloading data after you leave the page'),
  asks('midi', 'Use your MIDI devices'),
  fixed('usb', 'USB devices', 'Sygn does not connect sites to USB devices', 'block'),
  fixed('serial', 'Serial ports', 'Sygn does not connect sites to serial ports', 'block'),
  fixed('hid', 'HID devices', 'Sygn does not connect sites to HID devices', 'block'),
  fixed('fileSystem', 'File editing', 'Read and save the files and folders you pick in the system dialog', 'allow'),
  granted('mediaKeySystem', 'Protected content', 'Play DRM-protected media (this build has no Widevine)'),
  asks('clipboard-read', 'See text and images you copy'),
  granted('payment-handler', 'Payment handlers', 'Install payment handlers and take payments'),
  granted('storage-access', 'Embedded content', 'Let sites embedded in this one use their cookies'),
  asks('idle-detection', 'Know when you are using this device'),
  asks('window-management', 'Manage windows on all your displays'),
  asks('local-fonts', 'Use fonts installed on your computer'),
  asks('local-network', 'Reach devices on your local network'),
  // The system picker asks every time (displayCapture.ts): a remembered Allow would skip nothing.
  { key: 'display-capture', title: 'Screen sharing', description: 'Share your screen or a window, picked each time', default: 'ask', choices: ['block'] },
  granted('fullscreen', 'Full screen', 'Fill the screen'),
  granted('pointerLock', 'Pointer lock', 'Hide and capture the pointer, as games do'),
  granted('keyboardLock', 'Keyboard lock', 'Take keys such as Esc for itself in full screen'),
  granted('screen-wake-lock', 'Screen wake lock', 'Keep the screen from going to sleep'),
  granted('persistent-storage', 'Persistent storage', 'Keep its data when disk space runs low'),
];

/** Every permission of a site, with its decision: browser://site-settings. */
export function sitePermissionRows(origin: string): SitePermissionRow[] {
  const stored = new Set([...Object.keys(remembered[origin] ?? {}), ...Object.keys(untilQuit[origin] ?? {})]);
  // Decisions of keys the catalog does not list: "Open zoommtg: links".
  const more: CatalogEntry[] = [...stored]
    .filter((key) => !CATALOG.some((entry) => entry.key === key))
    .sort()
    .map((key) => {
      const wants = keyWants(key);
      return { key, title: keyTitle(key), description: wants.charAt(0).toUpperCase() + wants.slice(1), default: 'ask', choices: ['allow', 'block'] };
    });
  return [...CATALOG, ...more].map((entry) => {
    const decision = entry.choices.length > 0 ? lookup(origin, entry.key) ?? null : null;
    return { ...entry, decision, remembered: untilQuit[origin]?.[entry.key] === undefined };
  });
}

/** Forget every decision of a site: it asks again. */
export function resetSitePermissions(origin: string) {
  delete remembered[origin];
  delete untilQuit[origin];
  save();
  host.onChange();
}
