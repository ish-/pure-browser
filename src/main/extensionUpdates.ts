import { app, session } from 'electron';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { readZipFile, unzipTo, verifyCrx, type VerifiedCrx } from './crx';
import { closeExtensionPopup } from './extensionPopup';
import {
  compareVersions, disabledExtensions, extensionsDir, loadAndStart, setExtensionEnabled, withExtensionLock,
} from './installedExtensions';
import { writeFileAtomic } from './writeFileAtomic';
import { originalManifest } from './extensionSiteAccess';

/**
 * Updates of Web Store extensions: offered on browser://extensions, never installed unasked.
 *
 * electron-chrome-web-store installs every update it finds by itself (every 5 h and on app
 * activation), with whatever permissions it adds and without checking the package's signature;
 * that updater is off (`autoUpdate: false` in extensions.ts). A hijacked developer account or a
 * sold extension reaches users through exactly such an update, correctly signed. Instead:
 *
 * - The Web Store's update server is asked every 5 h (and from "Check for updates") about every
 *   extension installed from it, on or off. For one that is on, a newer version becomes an offer: downloaded at once to
 *   `userData/Extension Updates/`, checked (size and SHA-256 from the server's answer, CRX3
 *   signatures of the developer and of the Web Store, crx.ts), and compared with the installed
 *   manifest for the permissions and sites it adds.
 * - The user installs it from the page. Or, with the extension's Auto-update option on, it
 *   installs itself once the same version has been offered for `extensionsMinimumReleaseAge`
 *   days (a setting, as pnpm's minimumReleaseAge): a newer version in between restarts the
 *   count, and a version the store stopped offering is dropped. An update that adds permissions
 *   or sites, or an extension Google flags, is never installed by itself.
 * - Google's verdicts in the same answer are acted on as Chrome does
 *   (chrome/browser/extensions/omaha_attributes_handler.cc, extension_registrar.cc):
 *   `_malware` turns the extension off, and it cannot be turned on while the verdict stands;
 *   `_policy_violation` and `_potentially_uws` turn it off once, and the user may turn it on again
 *   (the same verdicts then leave it alone). Whatever was turned off comes back on when Google
 *   drops the verdicts, unless the user turned it off meanwhile. `error-unknownApplication`, an ID
 *   the store no longer has, is only shown.
 *
 * Requests go through Node's fetch, as the library's did, not the session's network stack, which
 * extensions can observe and block.
 *
 * State: `userData/extension-updates.json`.
 */

const UPDATE_URL = 'https://clients2.google.com/service/update2/crx';
const CHECK_URL = 'https://update.googleapis.com/service/update2/json';
const CHECK_EVERY_MS = 5 * 60 * 60 * 1000;
/** How often the timer looks whether a check is due: a timer does not run while the Mac sleeps. */
const TIMER_MS = 30 * 60 * 1000;
const FIRST_CHECK_DELAY_MS = 30 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_CRX_BYTES = 256 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30 * 1000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;

/** Google's verdicts about an installed extension, from the last check. */
export interface ExtensionFlags {
  malware?: boolean;
  policyViolation?: boolean;
  potentiallyUnwanted?: boolean;
  /** The store answered `error-unknownApplication`: removed, or never there. */
  notInStore?: boolean;
}

/** Verdicts that turn an extension off (Omaha attributes `_malware`, `_policy_violation`, `_potentially_uws`). */
export type GoogleVerdict = 'malware' | 'policyViolation' | 'potentiallyUnwanted';
const VERDICTS: readonly GoogleVerdict[] = ['malware', 'policyViolation', 'potentiallyUnwanted'];

interface VerdictState {
  /** Off because of these verdicts: on again when Google drops them all. Cleared when the user switches it. */
  turnedOff?: GoogleVerdict[];
  /** Policy or unwanted verdicts already acted on: they do not turn it off again (Chrome's acknowledged states). */
  actedOn?: GoogleVerdict[];
}

interface Offer {
  version: string;
  /** When a check first offered this version, ms. */
  firstSeen: number;
  /** When a check last offered it. */
  lastSeen: number;
  url: string;
  sha256?: string;
  size?: number;
  /** File name in Extension Updates/, once downloaded and verified. */
  file?: string;
  /** Permissions, sites and messaging origins the new manifest has and the installed one does not. */
  added?: string[];
  /** Why it cannot be installed: download or verification failure. */
  error?: string;
}

interface State {
  lastCheck: number;
  lastError?: string;
  /** Extensions whose Auto-update option is on. */
  autoUpdate: string[];
  offers: Record<string, Offer>;
  flags: Record<string, ExtensionFlags>;
  verdicts: Record<string, VerdictState>;
}

/** What the page shows about one extension's update. */
export interface ExtensionUpdateInfo {
  version: string;
  /** When it was first offered, ms. */
  since: number;
  added: string[];
  /** Downloaded and verified: Update installs it at once. */
  ready: boolean;
  error?: string;
  /** With Auto-update on and nothing added: when it installs itself if no newer version comes, ms. */
  autoAt?: number;
}

export interface ExtensionUpdatesState {
  checking: boolean;
  lastCheck: number;
  lastError?: string;
  minimumReleaseAgeDays: number;
  /** By extension ID; an ID without an entry has no update, no flags and Auto-update off. */
  extensions: Record<
    string,
    {
      autoUpdate: boolean;
      update?: ExtensionUpdateInfo;
      flags: ExtensionFlags;
      /** Off because of these verdicts of Google's; on again when Google drops them. */
      turnedOffBy?: GoogleVerdict[];
    }
  >;
}

/** For the title bar's button (windowControls.ts): what waits on browser://extensions, or null for nothing. */
export interface ExtensionNotice {
  /** Offered updates ready to install. */
  updates: number;
  /** Extensions off because of Google, or flagged as malware. */
  flagged: number;
}

export interface ExtensionUpdatesOptions {
  /** The `extensionsMinimumReleaseAge` setting. */
  minimumReleaseAgeDays: () => number;
  /** The state changed: offers, flags, an install. */
  onChange: () => void;
}

/* ────── State ────── */

const stateFile = () => path.join(app.getPath('userData'), 'extension-updates.json');
const updatesDir = () => path.join(app.getPath('userData'), 'Extension Updates');

let state: State = { lastCheck: 0, autoUpdate: [], offers: {}, flags: {}, verdicts: {} };
let options: ExtensionUpdatesOptions | null = null;
let checking: Promise<void> | null = null;
const installing = new Set<string>();

function loadState() {
  try {
    const saved = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    state = {
      lastCheck: Number(saved.lastCheck) || 0,
      lastError: typeof saved.lastError === 'string' ? saved.lastError : undefined,
      autoUpdate: Array.isArray(saved.autoUpdate) ? saved.autoUpdate.filter((id: unknown) => typeof id === 'string') : [],
      offers: saved.offers && typeof saved.offers === 'object' ? saved.offers : {},
      flags: saved.flags && typeof saved.flags === 'object' ? saved.flags : {},
      verdicts: saved.verdicts && typeof saved.verdicts === 'object' ? saved.verdicts : {},
    };
  } catch {
    // First run, or an unreadable file: start empty.
  }
}

function save() {
  try {
    writeFileAtomic(stateFile(), JSON.stringify(state, null, 2));
  } catch (err) {
    console.error('[Extensions] Could not save extension-updates.json:', err);
  }
}

function changed() {
  save();
  options?.onChange();
}

const minimumAgeDays = () => {
  const days = Number(options?.minimumReleaseAgeDays());
  return Number.isFinite(days) && days >= 0 ? days : 10;
};

export function extensionUpdatesState(): ExtensionUpdatesState {
  const days = minimumAgeDays();
  const extensions: ExtensionUpdatesState['extensions'] = {};
  const entry = (id: string) => (extensions[id] ??= { autoUpdate: state.autoUpdate.includes(id), flags: state.flags[id] ?? {} });
  for (const id of state.autoUpdate) entry(id);
  for (const id of Object.keys(state.flags)) entry(id);
  for (const [id, verdict] of Object.entries(state.verdicts)) {
    if (verdict.turnedOff?.length) entry(id).turnedOffBy = verdict.turnedOff;
  }
  for (const [id, offer] of Object.entries(state.offers)) {
    const auto = state.autoUpdate.includes(id) && !offer.added?.length && !offer.error && !isFlagged(id);
    entry(id).update = {
      version: offer.version,
      since: offer.firstSeen,
      added: offer.added ?? [],
      ready: Boolean(offer.file) && !offer.error,
      error: offer.error,
      autoAt: auto ? offer.firstSeen + days * DAY_MS : undefined,
    };
  }
  return { checking: checking !== null, lastCheck: state.lastCheck, lastError: state.lastError, minimumReleaseAgeDays: days, extensions };
}

const isFlagged = (id: string) => VERDICTS.some((v) => state.flags[id]?.[v]);

export function extensionNotice(): ExtensionNotice | null {
  const updates = Object.values(state.offers).filter((o) => o.file && !o.error).length;
  const ids = new Set([...Object.keys(state.flags), ...Object.keys(state.verdicts)]);
  const flagged = [...ids].filter((id) => state.flags[id]?.malware || state.verdicts[id]?.turnedOff?.length).length;
  return updates || flagged ? { updates, flagged } : null;
}

/** Refuse to turn on an extension Google marks as malware. */
export function assertMayEnable(id: string) {
  if (state.flags[id]?.malware) throw new Error('Google marked this extension as malware. It stays off while Google says so');
}

/** The user switched it on or off: it is theirs again, verdicts already acted on stay acted on. */
export function extensionSwitchedByUser(id: string) {
  const verdict = state.verdicts[id];
  if (!verdict?.turnedOff?.length) return;
  delete verdict.turnedOff;
  changed();
}

const union = <T,>(a: T[], b: T[]) => [...new Set([...a, ...b])];

/**
 * Act on Google's verdicts about one extension, as Chrome's ExtensionRegistrar does:
 * malware turns it off; a policy or unwanted verdict not acted on yet turns it off once; when
 * every verdict that turned it off is gone, it comes back on.
 */
async function applyVerdicts(id: string, flags: ExtensionFlags, on: boolean) {
  const verdict = (state.verdicts[id] ??= {});
  const current = VERDICTS.filter((v) => flags[v]);
  const grey = current.filter((v) => v !== 'malware');
  // As Chrome: acted-on policy/unwanted verdicts are forgotten once none is left
  if (!grey.length) delete verdict.actedOn;
  const fresh = grey.filter((v) => !(verdict.actedOn ?? []).includes(v));
  const turnOff: GoogleVerdict[] = [...(flags.malware ? (['malware'] as const) : []), ...fresh];
  // setExtensionEnabled does nothing while the extension is being switched: look, do not assume
  const isOn = () => Boolean(session.defaultSession.extensions.getExtension(id));

  if (on) {
    if (turnOff.length) {
      await setExtensionEnabled(id, false);
      if (!isOn()) {
        verdict.turnedOff = turnOff;
        if (fresh.length) verdict.actedOn = grey;
        console.warn(`[Extensions] Turned ${id} off: Google's verdict ${turnOff.join(', ')}`);
      }
    }
  } else {
    // Off already: a new policy/unwanted verdict counts as acted on, as it would have turned it off
    if (fresh.length) verdict.actedOn = grey;
    const heldBefore = verdict.turnedOff ?? [];
    if (heldBefore.length) {
      const held = union(heldBefore.filter((v) => current.includes(v)), turnOff);
      if (held.length) verdict.turnedOff = held;
      else {
        await setExtensionEnabled(id, true);
        if (isOn()) {
          delete verdict.turnedOff;
          console.log(`[Extensions] Turned ${id} on again: Google dropped its verdict`);
        }
      }
    }
  }
  // Off by the user stays off; a malware verdict also keeps it from being turned on (assertMayEnable)
  if (!verdict.turnedOff?.length && !verdict.actedOn?.length) delete state.verdicts[id];
}

/* ────── Asking the update server ────── */

interface OmahaApp {
  appid?: string;
  status?: string;
  updatecheck?: {
    status?: string;
    urls?: { url?: { codebase?: string }[] };
    manifest?: { version?: string; packages?: { package?: { hash_sha256?: string; size?: number }[] } };
    [attribute: string]: unknown;
  };
}

const fromStore = (manifest: unknown) => {
  const m = manifest as { key?: unknown; update_url?: unknown };
  return typeof m?.key === 'string' && m.key !== '' && m.update_url === UPDATE_URL;
};

/** Loaded extensions installed from the Web Store, as the library's updater picked them, in our folder. */
function storeExtensions(): Electron.Extension[] {
  return session.defaultSession.extensions
    .getAllExtensions()
    .filter((ext) => fromStore(ext.manifest) && path.dirname(ext.path) === path.join(extensionsDir(), ext.id));
}

const OMAHA_PLATFORMS: Record<string, string> = { darwin: 'mac', win32: 'win' };

/** The server's answer for each extension: the newest version, whatever is installed. */
async function askUpdateServer(ids: string[]): Promise<OmahaApp[]> {
  const chromeVersion = process.versions.chrome;
  const response = await fetch(CHECK_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'X-Goog-Update-Interactivity': 'bg',
      'X-Goog-Update-AppId': ids.join(','),
      'X-Goog-Update-Updater': `chromiumcrx-${chromeVersion}`,
    },
    body: JSON.stringify({
      request: {
        '@updater': 'chromiumcrx',
        acceptformat: 'crx3',
        // Without `version`: with it the server answers "noupdate" every time (the library's finding)
        app: ids.map((appid) => ({ appid, updatecheck: {} })),
        os: { platform: OMAHA_PLATFORMS[process.platform] ?? process.platform, arch: process.arch === 'ia32' ? 'x86' : process.arch },
        prodversion: chromeVersion,
        protocol: '3.1',
        requestid: crypto.randomUUID(),
      },
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`update server answered HTTP ${response.status}`);
  const text = await response.text();
  const prefix = ")]}'\n";
  if (!text.startsWith(prefix)) throw new Error('unexpected answer from the update server');
  const apps = JSON.parse(text.slice(prefix.length))?.response?.app;
  return Array.isArray(apps) ? apps : [];
}

/** An Omaha attribute such as `_malware`: Chrome reads a boolean; take the string "true" too. */
const attributeOn = (check: OmahaApp['updatecheck'], name: string) => check?.[name] === true || check?.[name] === 'true';

/* ────── Packages ────── */

const strings = (list: unknown): string[] => (Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : []);

/** What a manifest lets the extension do, as comparable strings. Optional permissions count: nothing here asks for them at run time. */
function rightsOf(manifest: any): Set<string> {
  const rights = new Set<string>([
    ...strings(manifest?.permissions),
    ...strings(manifest?.optional_permissions),
    ...strings(manifest?.host_permissions),
    ...strings(manifest?.optional_host_permissions),
  ]);
  for (const script of Array.isArray(manifest?.content_scripts) ? manifest.content_scripts : []) {
    for (const match of strings(script?.matches)) rights.add(match);
  }
  for (const match of strings(manifest?.externally_connectable?.matches)) rights.add(`messages from ${match}`);
  return rights;
}

/** Size and SHA-256 as the update server gave them, then the CRX3 signatures. */
function verifyPackage(file: Buffer, id: string, offer: Offer): VerifiedCrx {
  if (offer.size !== undefined && file.length !== offer.size) {
    throw new Error(`the package has ${file.length} bytes, the store said ${offer.size}`);
  }
  if (offer.sha256 && crypto.createHash('sha256').update(file).digest('hex') !== offer.sha256.toLowerCase()) {
    throw new Error("the package's SHA-256 is not the one the store gave");
  }
  return verifyCrx(file, id);
}

function readManifest(crx: VerifiedCrx): any {
  const data = readZipFile(crx.archive, 'manifest.json');
  if (!data) throw new Error('the package has no manifest.json');
  return JSON.parse(data.toString('utf8').replace(/^\uFEFF/, ''));
}

/** Download, verify and keep the offered package; note what it adds. */
async function stage(ext: Electron.Extension, offer: Offer): Promise<void> {
  if (!offer.url.startsWith('https://')) throw new Error('the download address is not https');
  if (offer.size !== undefined && offer.size > MAX_CRX_BYTES) throw new Error('the package is over 256 MB');
  const response = await fetch(offer.url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`download failed: HTTP ${response.status}`);
  if (Number(response.headers.get('content-length')) > MAX_CRX_BYTES) throw new Error('the package is over 256 MB');
  const file = Buffer.from(await response.arrayBuffer());
  const crx = verifyPackage(file, ext.id, offer);
  const manifest = readManifest(crx);
  if (manifest.version !== offer.version) throw new Error(`the package is version ${manifest.version}, the store said ${offer.version}`);
  // As published: the loaded manifest is narrowed while its site access is restricted (extensionSiteAccess.ts)
  const installed = rightsOf(originalManifest(ext.path) ?? ext.manifest);
  offer.added = [...rightsOf(manifest)].filter((right) => !installed.has(right));
  const name = `${ext.id}_${offer.version}.crx`;
  await fs.promises.mkdir(updatesDir(), { recursive: true });
  await fs.promises.writeFile(path.join(updatesDir(), name), file);
  offer.file = name;
}

/** Delete staged packages and unpacking leftovers that no offer refers to. */
async function cleanUpdatesDir() {
  let names: string[];
  try {
    names = await fs.promises.readdir(updatesDir());
  } catch {
    return;
  }
  const kept = new Set(Object.values(state.offers).map((o) => o.file));
  for (const name of names) {
    if (kept.has(name)) continue;
    await fs.promises.rm(path.join(updatesDir(), name), { recursive: true, force: true }).catch(() => {});
  }
}

/* ────── Checking ────── */

/** Ask the store now, refresh the offers, then install what Auto-update allows. One check at a time. */
export function checkExtensionUpdates(): Promise<void> {
  checking ??= runCheck().finally(() => {
    checking = null;
    changed();
  });
  options?.onChange(); // the page shows "Checking…"
  return checking;
}

async function runCheck(): Promise<void> {
  const now = Date.now();
  const extensions = storeExtensions();
  const byId = new Map(extensions.map((ext) => [ext.id, ext]));
  // Off: asked about too, for Google's verdicts; offered nothing
  const offIds = new Set(disabledExtensions().filter((e) => fromStore(e.manifest)).map((e) => e.id));
  // Off or removed since: forget the offer; removed: forget everything
  for (const id of Object.keys(state.offers)) if (!byId.has(id)) delete state.offers[id];
  for (const record of [state.flags, state.verdicts]) {
    for (const id of Object.keys(record)) if (!byId.has(id) && !offIds.has(id)) delete record[id];
  }
  state.lastCheck = now;
  if (byId.size + offIds.size === 0) {
    state.lastError = undefined;
    await cleanUpdatesDir();
    return;
  }

  let apps: OmahaApp[];
  try {
    apps = await askUpdateServer([...byId.keys(), ...offIds]);
    state.lastError = undefined;
  } catch (err) {
    state.lastError = err instanceof Error ? err.message : String(err);
    console.warn('[Extensions] Update check failed:', state.lastError);
    return;
  }

  for (const app of apps) {
    const id = app.appid;
    if (!id || (!byId.has(id) && !offIds.has(id))) continue;
    const check = app.updatecheck;
    const flags: ExtensionFlags = {
      malware: attributeOn(check, '_malware') || undefined,
      policyViolation: attributeOn(check, '_policy_violation') || undefined,
      potentiallyUnwanted: attributeOn(check, '_potentially_uws') || undefined,
      notInStore: app.status === 'error-unknownApplication' || undefined,
    };
    if (Object.values(flags).some(Boolean)) state.flags[id] = flags;
    else delete state.flags[id];
    try {
      await applyVerdicts(id, flags, byId.has(id));
    } catch (err) {
      console.error(`[Extensions] Could not act on Google's verdict about ${id}:`, err);
    }
    // Offers only for what is still on
    const ext = session.defaultSession.extensions.getExtension(id);
    if (!ext || !byId.has(id)) {
      delete state.offers[id];
      continue;
    }

    const version = check?.status === 'ok' ? check.manifest?.version : undefined;
    const url = check?.urls?.url?.[0]?.codebase;
    if (!version || !url || compareVersions(ext.version, version) >= 0) {
      // Up to date, or the store no longer offers what it did
      delete state.offers[ext.id];
      continue;
    }
    const pkg = check?.manifest?.packages?.package?.[0];
    let offer = state.offers[ext.id];
    if (!offer || offer.version !== version) {
      offer = { version, firstSeen: now, lastSeen: now, url };
      state.offers[ext.id] = offer;
    }
    offer.lastSeen = now;
    offer.url = url;
    offer.sha256 = pkg?.hash_sha256;
    offer.size = typeof pkg?.size === 'number' ? pkg.size : undefined;
    if (!offer.file) {
      try {
        await stage(ext, offer);
        offer.error = undefined;
      } catch (err) {
        offer.error = err instanceof Error ? err.message : String(err);
        console.warn(`[Extensions] Update ${ext.id} ${version} not staged:`, offer.error);
      }
    }
  }
  await cleanUpdatesDir();

  // Auto-update: the same version offered for the whole wait, offered again just now, nothing added
  const waitMs = minimumAgeDays() * DAY_MS;
  for (const id of state.autoUpdate) {
    const offer = state.offers[id];
    if (!offer?.file || offer.error || offer.added?.length || isFlagged(id)) continue;
    if (offer.lastSeen !== now || now - offer.firstSeen < waitMs) continue;
    try {
      await installExtensionUpdate(id);
      console.log(`[Extensions] Auto-updated ${id} to ${offer.version}`);
    } catch (err) {
      console.warn(`[Extensions] Auto-update of ${id} failed:`, err);
    }
  }
}

/* ────── Installing ────── */

/** Install the offered update of `id` now (Update on the page, or Auto-update). */
export async function installExtensionUpdate(id: string): Promise<void> {
  const offer = state.offers[id];
  if (!offer?.file || offer.error) throw new Error('No update ready for this extension');
  if (installing.has(id)) return;
  installing.add(id);
  const unpacked = path.join(updatesDir(), `${id}_${crypto.randomUUID()}`);
  try {
    // Verified again: the file sat on disk since the check
    const crx = verifyPackage(await fs.promises.readFile(path.join(updatesDir(), offer.file)), id, offer);
    await unzipTo(crx.archive, unpacked);
    const manifestFile = path.join(unpacked, 'manifest.json');
    const manifest = JSON.parse((await fs.promises.readFile(manifestFile, 'utf8')).replace(/^\uFEFF/, ''));
    if (manifest.version !== offer.version) throw new Error(`the package is version ${manifest.version}, not ${offer.version}`);
    // Loaded unpacked, an extension's ID comes from its manifest key, as the library writes it
    manifest.key = crx.publicKey;
    await fs.promises.writeFile(manifestFile, JSON.stringify(manifest, null, 2));

    await withExtensionLock(id, async () => {
      const ext = session.defaultSession.extensions.getExtension(id);
      if (!ext) throw new Error('The extension is off or was removed');
      const idDir = path.join(extensionsDir(), id);
      if (path.dirname(ext.path) !== idDir) throw new Error(`${id} was not installed from the Web Store`);
      // The library's layout; its loader takes the newest version folder at startup
      const target = path.join(idDir, `${offer.version}_0`);
      if (target === ext.path) throw new Error(`${offer.version} is installed already`);
      await fs.promises.rm(target, { recursive: true, force: true });
      await fs.promises.rename(unpacked, target);
      closeExtensionPopup(id);
      session.defaultSession.extensions.removeExtension(id);
      try {
        // Loaded with the site access set for it (prepareOnLoad, extensionSiteAccess.ts)
        await loadAndStart(target);
      } catch (err) {
        await fs.promises.rm(target, { recursive: true, force: true }).catch(() => {});
        await loadAndStart(ext.path).catch(() => {});
        throw err;
      }
      await fs.promises.rm(ext.path, { recursive: true, force: true });
    });
    delete state.offers[id];
    await fs.promises.rm(path.join(updatesDir(), offer.file), { force: true });
  } finally {
    installing.delete(id);
    await fs.promises.rm(unpacked, { recursive: true, force: true }).catch(() => {});
    changed();
  }
}

export function setExtensionAutoUpdate(id: string, on: boolean) {
  state.autoUpdate = state.autoUpdate.filter((other) => other !== id);
  if (on) state.autoUpdate.push(id);
  changed();
}

/* ────── Schedule ────── */

/** Read the saved state and check every 5 h, the first time shortly after startup. Call once extensions are loaded. */
export function setupExtensionUpdates(opts: ExtensionUpdatesOptions) {
  options = opts;
  loadState();
  // Packages may have been deleted by hand: offer them again at the next check
  for (const offer of Object.values(state.offers)) {
    if (offer.file && !fs.existsSync(path.join(updatesDir(), offer.file))) offer.file = undefined;
  }
  const due = () => {
    if (Date.now() - state.lastCheck >= CHECK_EVERY_MS) void checkExtensionUpdates();
  };
  setTimeout(due, FIRST_CHECK_DELAY_MS).unref();
  setInterval(due, TIMER_MS).unref();
  opts.onChange(); // the saved state: the title bar's button
}

/** The minimum age setting changed: the page's "installs on" dates move. */
export function extensionUpdateSettingsChanged() {
  options?.onChange();
}
