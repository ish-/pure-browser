import { app, session } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { writeFileAtomic } from './writeFileAtomic';
import { isExtensionInstalled } from './installedExtensions';

/**
 * chrome.runtime.onInstalled. Electron never fires it: its loader adds an
 * extension without Chromium's install step (checked on Electron 45 with a probe
 * extension: neither onInstalled nor onStartup reached its worker). Extensions
 * do their first-run setup there. Bitwarden turns its inline autofill menu on
 * only from it (the setting's default is off), so without it the menu never
 * shows on login fields.
 *
 * The version of every extension seen here is kept in extension-installs.json.
 * An extension that loads with an id not seen before gets `{ reason: 'install' }`,
 * one with another version `{ reason: 'update', previousVersion }`. Turning one
 * off and on is neither, as in Chrome. An uninstalled extension is forgotten, so
 * installing it again is an install.
 *
 * The event goes through the library's router once the extension listens for
 * it: preload-extension-compat.ts turns `chrome.runtime.onInstalled` into an
 * event of the router's kind. Waiting for its listener uses the router's
 * internals (`listeners`), like extensionCommands.ts does.
 *
 * The first run of this code records what is installed and fires nothing: those
 * extensions were installed earlier, and a late 'install' could reset their
 * settings or open their welcome pages.
 */

const EVENT = 'runtime.onInstalled';
/** How long a freshly loaded extension has to start listening. */
const LISTEN_TIMEOUT_MS = 15_000;
/** Uninstall unloads first and deletes the files after; give it time before deciding. */
const FORGET_DELAY_MS = 5_000;

type InstalledDetails = { reason: 'install' } | { reason: 'update'; previousVersion: string };

/** The part of electron-chrome-extensions' internals used here (`#ctx.router`), not public API. */
interface LibraryInternals {
  ctx?: {
    router?: {
      listeners?: Map<string, Array<{ extensionId: string }>>;
      sendEvent(extensionId: string, eventName: string, ...args: unknown[]): void;
    };
  };
}

const recordFile = () => path.join(app.getPath('userData'), 'extension-installs.json');

/** Extension id → the version last seen. */
let seen: Record<string, string> = {};
let saving: Promise<void> = Promise.resolve();

function save() {
  saving = saving
    .then(() => writeFileAtomic(recordFile(), JSON.stringify(seen, null, 2)))
    .catch((err) => console.error('[Extensions] Could not save extension-installs.json:', err));
}

/**
 * The record, or null when there is none yet (first run). An unreadable or
 * damaged one is null too: better to fire nothing than 'install' for everything.
 */
function load(): Record<string, string> | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(recordFile(), 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.fromEntries(Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'));
    }
    console.error('[Extensions] extension-installs.json is not an object; starting over');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[Extensions] Could not read extension-installs.json; starting over:', err);
  }
  return null;
}

/** Fire onInstalled as soon as the extension listens for it; give up if it does not in time. */
function dispatch(library: unknown, ext: Electron.Extension, details: InstalledDetails) {
  const router = (library as LibraryInternals | null)?.ctx?.router;
  if (!router?.listeners || typeof router.sendEvent !== 'function') {
    console.error(`[Extensions] runtime.onInstalled not sent to ${ext.name}: electron-chrome-extensions' internals changed`);
    return;
  }
  const ses = session.defaultSession;
  const manifest = ext.manifest as { manifest_version?: number; background?: { service_worker?: string } };
  if (manifest.manifest_version === 3 && manifest.background?.service_worker) {
    ses.serviceWorkers.startWorkerForScope(`chrome-extension://${ext.id}/`).catch(() => {});
  }
  const deadline = Date.now() + LISTEN_TIMEOUT_MS;
  const attempt = () => {
    // Unloaded or replaced by another version meanwhile: that load has its own attempt.
    if (ses.extensions.getExtension(ext.id)?.version !== ext.version) return;
    if (router.listeners!.get(EVENT)?.some((l) => l.extensionId === ext.id)) {
      console.log(`[Extensions] runtime.onInstalled → ${ext.name} ${ext.version}: ${details.reason}`);
      router.sendEvent(ext.id, EVENT, details);
      return;
    }
    if (Date.now() < deadline) setTimeout(attempt, 100);
  };
  attempt();
}

/** Call once the extensions installed at startup are loaded (after setupExtensions). */
export function setupExtensionInstallEvents(library: () => unknown) {
  const extensions = session.defaultSession.extensions;
  const record = load();
  seen = record ?? {};

  const check = (ext: Electron.Extension) => {
    const previous = seen[ext.id];
    seen[ext.id] = ext.version;
    if (previous === ext.version) return;
    dispatch(library(), ext, previous === undefined ? { reason: 'install' } : { reason: 'update', previousVersion: previous });
  };

  for (const id of Object.keys(seen)) {
    if (!extensions.getExtension(id) && !isExtensionInstalled(id)) delete seen[id];
  }
  for (const ext of extensions.getAllExtensions()) {
    if (record) check(ext);
    else seen[ext.id] = ext.version;
  }
  save();

  extensions.on('extension-loaded', (_event, ext) => {
    check(ext);
    save();
  });
  extensions.on('extension-unloaded', (_event, ext) => {
    setTimeout(() => {
      if (!(ext.id in seen) || extensions.getExtension(ext.id) || isExtensionInstalled(ext.id)) return;
      delete seen[ext.id];
      save();
    }, FORGET_DELAY_MS);
  });
}
