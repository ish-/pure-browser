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

/** Pages that never prompt: extensions (their permissions were shown at install) and DevTools. */
const TRUSTED_PROTOCOLS = new Set(['chrome-extension:', 'devtools:']);

function keyTitle(key: string): string {
  if (key.startsWith(OPEN_EXTERNAL)) return `Open ${key.slice(OPEN_EXTERNAL.length)}: links`;
  return KEY_TEXT[key]?.[0] ?? key;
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

async function decideRequest(wc: WebContents, permission: string, details: Record<string, any>): Promise<boolean> {
  const site = siteOf(wc, details.requestingUrl);
  if (!site) return false;
  if (isTrusted(site) || ALWAYS_ALLOW.has(permission)) return true;

  const keys = keysFor(permission, details);
  if (keys.length === 0) return false;
  const state = evaluate(site, keys);
  return typeof state === 'boolean' ? state : prompt(wc, site, keys, details);
}

function decideCheck(wc: WebContents | null, permission: string, requestingOrigin: string, details: Record<string, any>): boolean {
  const site = siteOf(wc, details.requestingUrl ?? requestingOrigin);
  if (!site) return false;
  if (isTrusted(site) || ALWAYS_ALLOW.has(permission)) return true;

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
