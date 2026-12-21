/**
 * Sygn as the system's default browser (browser://settings → General), and the links and HTML files
 * other apps hand it. See docs/architecture/default-browser.md.
 */
import { app } from 'electron';
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { droppedItems, type FilesAndLinks } from './localFiles';

/** What browser://settings shows in its Default browser row. */
export interface DefaultBrowserStatus {
  /** Sygn opens the http and https links of other apps. */
  isDefault: boolean;
  /** The app that opens https links, by name ('Arc'); '' when none or unknown. */
  current: string;
  /** Why Sygn cannot become the default here; absent when it can. */
  unavailable?: string;
}

const SCHEMES = ['http', 'https'];

let claimsWebLinks: boolean | undefined;

/**
 * The app bundle's Info.plist claims http and https (CFBundleURLTypes): macOS makes no app the
 * handler of a scheme it does not claim. Electron.app, which `electron .` runs in, claims none;
 * dist/Sygn.app (scripts/start.ts) claims both. Read once: the bundle does not change while it runs.
 */
function bundleClaimsWebLinks(): boolean {
  if (claimsWebLinks !== undefined) return claimsWebLinks;
  const plist = path.join(process.resourcesPath, '..', 'Info.plist');
  try {
    // plutil reads both the XML and the binary format; it fails when the key is missing.
    const types: unknown = JSON.parse(execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleURLTypes', 'json', '-o', '-', plist], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }));
    const schemes = new Set((Array.isArray(types) ? types : [])
      .flatMap((t) => (Array.isArray(t?.CFBundleURLSchemes) ? t.CFBundleURLSchemes : []))
      .map((s: unknown) => String(s).toLowerCase()));
    claimsWebLinks = SCHEMES.every((s) => schemes.has(s));
  } catch {
    claimsWebLinks = false;
  }
  return claimsWebLinks;
}

export function defaultBrowserStatus(): DefaultBrowserStatus {
  // The bundle's name as Finder shows it: 'Arc.app' while Finder shows all extensions (measured).
  const current = app.getApplicationNameForProtocol('https://example.com').replace(/\.app$/i, '');
  if (process.platform !== 'darwin') {
    return { isDefault: false, current, unavailable: 'On macOS only for now: choose the default browser in the system settings' };
  }
  if (!bundleClaimsWebLinks()) {
    return {
      isDefault: false,
      current,
      unavailable: 'This copy runs inside Electron.app, which macOS offers no links to. Start it with npm start, which runs it as Sygn.app',
    };
  }
  return { isDefault: SCHEMES.every((s) => app.isDefaultProtocolClient(s)), current };
}

/**
 * Asks macOS to make Sygn the handler of http and https. macOS is expected to ask the user to
 * confirm and to answer before they do (not tested): the status returned may be the one before,
 * and the page asks again until it changes.
 */
export function makeDefaultBrowser(): DefaultBrowserStatus {
  const status = defaultBrowserStatus();
  if (status.unavailable || status.isDefault) return status;
  for (const scheme of SCHEMES) {
    if (!app.setAsDefaultProtocolClient(scheme)) console.warn(`[DefaultBrowser] macOS refused to make Sygn the handler of ${scheme}`);
  }
  return defaultBrowserStatus();
}

/* ────── Links and files from other apps ────── */

let open: ((items: FilesAndLinks) => void) | undefined;
const waiting: FilesAndLinks = { files: [], folders: [], links: [] };

function receive(items: FilesAndLinks) {
  if (!items.files.length && !items.folders.length && !items.links.length) return;
  if (open) {
    open(items);
    return;
  }
  waiting.files.push(...items.files);
  waiting.folders.push(...items.folders);
  waiting.links.push(...items.links);
}

/**
 * Listens for the links (`open-url`) and files (`open-file`: the HTML files Sygn.app claims, or
 * dropped on its Dock icon) that other apps hand Sygn. Called before `ready`: an app that launches
 * Sygn hands them over before it, and they wait for `openFromOtherApps`.
 */
export function receiveFromOtherApps(): void {
  app.on('open-url', (event, url) => {
    event.preventDefault();
    // Sygn.app claims only these; any other scheme is not ours to open.
    receive({ files: [], folders: [], links: /^https?:/i.test(url) ? [url] : [] });
  });
  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    receive(droppedItems({ paths: [filePath] }));
  });
}

/** Something handed over before `openFromOtherApps`: startup leaves the window to it. */
export function waitingFromOtherApps(): boolean {
  return waiting.files.length + waiting.folders.length + waiting.links.length > 0;
}

/** From now on `opener` opens what other apps hand Sygn, first what came before. */
export function openFromOtherApps(opener: (items: FilesAndLinks) => void): void {
  open = opener;
  if (!waitingFromOtherApps()) return;
  const items = { files: waiting.files.splice(0), folders: waiting.folders.splice(0), links: waiting.links.splice(0) };
  opener(items);
}
