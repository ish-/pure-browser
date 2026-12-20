import { app, nativeImage, session, shell } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { uninstallExtension } from 'electron-chrome-web-store';
import { closeExtensionPopup } from './extensionPopup';
import { extensionShortcuts, type ExtensionShortcut } from './extensionCommands';
import { localizer, readJson } from './extensionLocale';
import { forgetSiteAccess, originalManifest, prepareManifest, siteAccessDetails, type SiteAccessDetails } from './extensionSiteAccess';
import { forgetExtensionVisibility, isExtensionHidden } from './extensionVisibility';

export type { ExtensionShortcut };

/**
 * Installed extensions as browser://extensions shows them (the page is
 * src/renderer/components/ExtensionsPage): details, on/off, uninstall. Updates are
 * extensionUpdates.ts.
 *
 * Electron has no "disabled" state: an extension is loaded or it is not. Turning one
 * off unloads it and moves its folder from userData/Extensions, which
 * electron-chrome-web-store loads at startup, to userData/Disabled Extensions;
 * turning it on moves the folder back and loads it. So a disabled extension never
 * runs, not even for a moment at startup, and is not updated until it is on again.
 * If the Web Store installs it again meanwhile, that fresh copy wins and the disabled
 * one is deleted.
 */

export interface ExtensionDetails {
  id: string;
  name: string;
  version: string;
  description: string;
  enabled: boolean;
  /** PNG data URL (the page's CSP allows no other images); '' when there is no usable icon. */
  icon: string;
  manifestVersion: number;
  /** API permissions: "storage", "tabs"… */
  permissions: string[];
  /** Its site access, set in its menu or on the page (extensionSiteAccess.ts); null when it asks for no site. */
  siteAccess: SiteAccessDetails | null;
  /** Has a toolbar action (an icon in the title bar strip). */
  hasAction: boolean;
  /** Its icon is left out of the title bar strip (extensionVisibility.ts). */
  hidden: boolean;
  /** Has an options page (`options_ui` / `options_page`). */
  hasOptions: boolean;
  homepageUrl?: string;
  /** Its chrome.commands and their keys (extensionCommands.ts). */
  shortcuts: ExtensionShortcut[];
  /** The folder it runs from. */
  path: string;
}

/** The manifest fields read here. */
interface Manifest {
  name?: string;
  version?: string;
  description?: string;
  default_locale?: string;
  manifest_version?: number;
  icons?: Record<string, string>;
  action?: { default_icon?: string | Record<string, string> };
  page_action?: unknown;
  browser_action?: { default_icon?: string | Record<string, string> };
  permissions?: unknown;
  host_permissions?: unknown;
  content_scripts?: Array<{ matches?: unknown }>;
  options_ui?: { page?: string };
  options_page?: string;
  homepage_url?: string;
  background?: { service_worker?: string };
  commands?: unknown;
}

const EXTENSION_ID = /^[a-p]{32}$/;
/** Icon size sent to the page: 48 CSS px on a 2x screen. */
const ICON_SIZE = 96;

export const isExtensionId = (value: unknown): value is string => typeof value === 'string' && EXTENSION_ID.test(value);

export const extensionsDir = () => path.join(app.getPath('userData'), 'Extensions');
const disabledDir = () => path.join(app.getPath('userData'), 'Disabled Extensions');

/** Extensions being turned on or off right now. */
const busy = new Set<string>();

/* ────── Change notifications ────── */

let notify: (() => void) | null = null;
let notifyTimer: NodeJS.Timeout | undefined;

/** Coalesced: an update unloads and loads, a toggle unloads and then moves files. */
function changed() {
  if (!notify) return;
  clearTimeout(notifyTimer);
  notifyTimer = setTimeout(() => notify?.(), 100);
}

/** The list differs for a reason of its own (site access of an extension that is off, title bar visibility). */
export const notifyExtensionsChanged = () => changed();

/** Call `onChange` whenever the list may differ: install, uninstall, update, on/off. */
export function watchInstalledExtensions(onChange: () => void) {
  notify = onChange;
  const extensions = session.defaultSession.extensions;
  extensions.on('extension-loaded', (_event, ext) => {
    if (busy.has(ext.id)) return changed();
    // Installed again from the Web Store while disabled: drop the old copy.
    fs.promises.rm(path.join(disabledDir(), ext.id), { recursive: true, force: true }).catch(() => {}).finally(changed);
  });
  extensions.on('extension-unloaded', () => changed());
}

/* ────── Reading ────── */

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

/** The newest version folder of an installed extension: `<idDir>/<version>_0`. */
function newestVersionDir(idDir: string): { dir: string; manifest: Manifest } | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(idDir, { withFileTypes: true });
  } catch {
    return null;
  }
  let best: { dir: string; manifest: Manifest } | null = null;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(idDir, entry.name);
    const manifest: Manifest | null = readJson(path.join(dir, 'manifest.json'));
    if (!manifest?.version) continue;
    if (!best || compareVersions(manifest.version, best.manifest.version!) > 0) best = { dir, manifest };
  }
  return best;
}

/** The manifest's icon closest to ICON_SIZE (or else the action's), as a data URL. */
function iconDataUrl(dir: string, manifest: Manifest): string {
  const action = manifest.action ?? manifest.browser_action;
  const actionIcon = typeof action?.default_icon === 'string' ? { '16': action.default_icon } : action?.default_icon;
  for (const set of [manifest.icons, actionIcon]) {
    if (!set) continue;
    const sizes = Object.keys(set).map(Number).filter((n) => n > 0).sort((a, b) => a - b);
    if (sizes.length === 0) continue;
    const size = sizes.find((s) => s >= ICON_SIZE) ?? sizes[sizes.length - 1];
    const file = path.resolve(dir, `.${path.sep}${set[String(size)]}`);
    if (!file.startsWith(dir + path.sep)) continue;
    const image = nativeImage.createFromPath(file);
    if (image.isEmpty()) continue;
    return (image.getSize().width > ICON_SIZE ? image.resize({ width: ICON_SIZE, quality: 'best' }) : image).toDataURL();
  }
  return '';
}

const strings = (list: unknown): string[] => (Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : []);
const isMatchPattern = (p: string) => p === '<all_urls>' || p.includes('://');

function describe(id: string, dir: string, manifest: Manifest, enabled: boolean, loadedName?: string): ExtensionDetails {
  const t = localizer(dir, manifest);
  const permissions = strings(manifest.permissions);
  // Its sites as published: manifest.json is narrowed while its site access is restricted
  const published: Manifest = originalManifest(dir) ?? manifest;
  return {
    id,
    name: t(loadedName || manifest.name || id),
    version: manifest.version ?? '',
    description: t(manifest.description ?? ''),
    enabled,
    icon: iconDataUrl(dir, manifest),
    manifestVersion: manifest.manifest_version ?? 2,
    permissions: permissions.filter((p) => !isMatchPattern(p)), // MV2 lists hosts among the permissions
    siteAccess: siteAccessDetails(id, published),
    hasAction: Boolean(manifest.action || manifest.browser_action || manifest.page_action),
    hidden: isExtensionHidden(id),
    hasOptions: Boolean(manifest.options_ui?.page || manifest.options_page),
    homepageUrl: typeof manifest.homepage_url === 'string' ? manifest.homepage_url : undefined,
    shortcuts: extensionShortcuts(id, loadedName || manifest.name || id, dir, manifest, enabled),
    path: dir,
  };
}

/** Every installed extension, on or off, by name. */
export function listInstalledExtensions(): ExtensionDetails[] {
  const result = session.defaultSession.extensions
    .getAllExtensions()
    .map((ext) => describe(ext.id, ext.path, ext.manifest as Manifest, true, ext.name));
  const loaded = new Set(result.map((e) => e.id));
  let disabled: string[] = [];
  try {
    disabled = fs.readdirSync(disabledDir()).filter(isExtensionId);
  } catch {
    // No folder: nothing was ever turned off.
  }
  for (const id of disabled) {
    if (loaded.has(id)) continue;
    const found = newestVersionDir(path.join(disabledDir(), id));
    if (found) result.push(describe(id, found.dir, found.manifest, false));
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

/** Extensions that are off, with the manifest of their newest version folder. */
export function disabledExtensions(): { id: string; version: string; manifest: Record<string, unknown> }[] {
  let ids: string[] = [];
  try {
    ids = fs.readdirSync(disabledDir()).filter(isExtensionId);
  } catch {
    return [];
  }
  const loaded = session.defaultSession.extensions;
  return ids.flatMap((id) => {
    const found = loaded.getExtension(id) ? null : newestVersionDir(path.join(disabledDir(), id));
    return found ? [{ id, version: found.manifest.version ?? '', manifest: found.manifest as Record<string, unknown> }] : [];
  });
}

/** Installed from the Web Store, on or off: it has a folder in Extensions or Disabled Extensions. */
export function isExtensionInstalled(id: string): boolean {
  return fs.existsSync(path.join(extensionsDir(), id)) || fs.existsSync(path.join(disabledDir(), id));
}

/** The folder an installed extension runs from, or would when turned on; null if it is not installed. */
export function extensionDir(id: string): string | null {
  return session.defaultSession.extensions.getExtension(id)?.path ?? newestVersionDir(path.join(disabledDir(), id))?.dir ?? null;
}

/** Reveal the folder an installed extension runs from (or would, when turned on). */
export function showExtensionInFolder(id: string) {
  const dir = session.defaultSession.extensions.getExtension(id)?.path ?? newestVersionDir(path.join(disabledDir(), id))?.dir;
  if (dir) shell.showItemInFolder(dir);
}

/** chrome-extension:// URL of the extension's options page, if it is on and has one. */
export function extensionOptionsUrl(id: string): string | undefined {
  const ext = session.defaultSession.extensions.getExtension(id);
  const manifest = ext?.manifest as Manifest | undefined;
  const page = manifest?.options_ui?.page || manifest?.options_page;
  if (!ext || !page) return undefined;
  const url = new URL(page, ext.url);
  return url.protocol === 'chrome-extension:' && url.host === id ? url.href : undefined;
}

/* ────── Changing ────── */

/** Load an extension's folder and start its MV3 worker. */
export async function loadAndStart(dir: string) {
  const ses = session.defaultSession;
  const ext = await ses.extensions.loadExtension(dir);
  // As electron-chrome-web-store's loader does at startup: an MV3 worker does not start by itself.
  const manifest = ext.manifest as Manifest;
  if (manifest.manifest_version === 3 && manifest.background?.service_worker) {
    await ses.serviceWorkers.startWorkerForScope(`chrome-extension://${ext.id}`).catch(() => {});
  }
}

async function disable(id: string) {
  const ext = session.defaultSession.extensions.getExtension(id);
  if (!ext) return;
  const from = path.join(extensionsDir(), id);
  const to = path.join(disabledDir(), id);
  if (path.dirname(ext.path) !== from) throw new Error(`${id} was not installed from the Web Store`);
  closeExtensionPopup(id);
  session.defaultSession.extensions.removeExtension(id);
  try {
    await fs.promises.mkdir(disabledDir(), { recursive: true });
    await fs.promises.rm(to, { recursive: true, force: true });
    await fs.promises.rename(from, to);
  } catch (err) {
    // Still in Extensions/, so it would load next time: run it now too.
    await loadAndStart(ext.path).catch(() => {});
    throw err;
  }
}

async function enable(id: string) {
  if (session.defaultSession.extensions.getExtension(id)) return;
  const from = path.join(disabledDir(), id);
  const to = path.join(extensionsDir(), id);
  if (fs.existsSync(to)) {
    // A copy is installed already; it wins.
    await fs.promises.rm(from, { recursive: true, force: true });
  } else {
    await fs.promises.mkdir(extensionsDir(), { recursive: true });
    await fs.promises.rename(from, to);
  }
  const found = newestVersionDir(to);
  if (!found) throw new Error(`${id}: no manifest under ${to}`);
  // Its manifest gets its site access on the way in (prepareOnLoad, extensionSiteAccess.ts)
  await loadAndStart(found.dir);
}

export async function setExtensionEnabled(id: string, enabled: boolean): Promise<void> {
  if (busy.has(id)) return;
  busy.add(id);
  try {
    await (enabled ? enable(id) : disable(id));
  } finally {
    busy.delete(id);
    changed();
  }
}

/** Remove an extension, on or off, with its files. */
export async function uninstallInstalledExtension(id: string): Promise<void> {
  closeExtensionPopup(id);
  try {
    await uninstallExtension(id, { session: session.defaultSession });
    await fs.promises.rm(path.join(disabledDir(), id), { recursive: true, force: true });
    forgetSiteAccess(id);
    forgetExtensionVisibility(id);
  } finally {
    changed();
  }
}

/**
 * Run `task` with `id` marked busy, so it is not turned on or off meanwhile (extensionUpdates.ts
 * swaps its folder). Throws if the extension is being changed already.
 */
export async function withExtensionLock<T>(id: string, task: () => Promise<T>): Promise<T> {
  if (busy.has(id)) throw new Error('The extension is being changed, try again');
  busy.add(id);
  try {
    return await task();
  } finally {
    busy.delete(id);
    changed();
  }
}

/**
 * Load an extension again with the manifest its site access gives it now (extensionSiteAccess.ts):
 * Electron cannot change what a loaded extension may reach. Its worker restarts, chrome.storage.session
 * is emptied, and its content scripts in open pages lose their extension until the page loads again.
 * Resolves with false when manifest.json did not change, so nothing was reloaded.
 */
export async function reloadExtension(id: string): Promise<boolean> {
  return withExtensionLock(id, async () => {
    const ext = session.defaultSession.extensions.getExtension(id);
    if (!ext) return false;
    if (!prepareManifest(id, ext.path)) return false;
    closeExtensionPopup(id);
    session.defaultSession.extensions.removeExtension(id);
    await loadAndStart(ext.path);
    return true;
  });
}

/** After a failed reloadExtension: the manifest prepared again (from the site access put back) and loaded. */
export async function loadExtensionAgain(id: string, dir: string): Promise<void> {
  await withExtensionLock(id, async () => {
    if (session.defaultSession.extensions.getExtension(id)) return;
    prepareManifest(id, dir);
    await loadAndStart(dir);
  });
}
