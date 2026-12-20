import { BaseWindow, BrowserWindow, MenuItemConstructorOptions, session } from 'electron';
import { localizer } from './extensionLocale';
import { extensionPopupWindow, openExtensionPopup } from './extensionPopup';
import type { TabManager } from './TabManager';
import { removeRowAccelerator } from '../shared/commands';

/**
 * chrome.commands: the keyboard shortcuts extensions declare in their manifest
 * (`commands.<name>.suggested_key`). electron-chrome-extensions 4.10 only lists them
 * (`commands.getAll`, always with an empty shortcut) and never fires `onCommand`;
 * Electron has nothing of its own. Here they become items of an "Extensions"
 * application menu, local to the app like all our hotkeys (never globalShortcut,
 * so `global: true` is ignored):
 * - `_execute_action` (MV2: `_execute_browser_action`, `_execute_page_action`) does
 *   what a click on the toolbar button does: opens the popup below the window's
 *   top-right corner, or fires action.onClicked. The same keys on the open popup
 *   close it, as in Chrome;
 * - any other command goes to the extension as `commands.onCommand(name, tab)`.
 *
 * A suggested shortcut is assigned only if its keys are free: our menu items and
 * the default keys of the menu roles we use win, then extensions in load order.
 * browser://extensions shows each command's shortcut, or who has its keys.
 *
 * Sending events and filling in `getAll` uses the library's internals, which its
 * public API does not cover (LibraryInternals). They are checked at call time, so
 * an update that changes them stops the commands with a logged error.
 */

export interface ExtensionCommandsHost {
  getManager(win: BaseWindow): TabManager | undefined;
  /** The ElectronChromeExtensions instance. */
  library(): unknown;
  /** The commands changed: build the application menu again. */
  onChange(): void;
  /**
   * Before a click on the action: a restricted extension gets the page's site until quit
   * (extensionMenu.ts). Resolves with whether it was loaded again for that.
   */
  ensureClickAccess(win: BrowserWindow, extensionId: string): Promise<boolean>;
  /** action.onClicked for an extension without a popup; after a reload, once it listens. */
  sendActionClick(win: BrowserWindow, extensionId: string, reloaded: boolean): Promise<void>;
}

/** One command as browser://extensions shows it. */
export interface ExtensionShortcut {
  /** As in the manifest; `_execute_action` opens the popup. */
  name: string;
  description: string;
  /** Its keys here, in the platform's style ("⇧⌘L"); '' when it has none. */
  shortcut: string;
  /** The keys the extension suggests, when they were taken. */
  suggested?: string;
  /** Who has the suggested keys. */
  takenBy?: string;
}

/** The parts of electron-chrome-extensions' internals used here (`#ctx`, `#api`), not public API. */
interface LibraryInternals {
  ctx?: {
    router?: { sendEvent(extensionId: string, eventName: string, ...args: unknown[]): void };
    store?: { getActiveTabFromWindow(win: BaseWindow): Electron.WebContents | undefined };
  };
  api?: {
    tabs?: { getTabDetails(tab: Electron.WebContents): unknown };
    browserAction?: {
      getPopupUrl(extensionId: string, tabId: number): string | undefined;
    };
    commands?: { commandMap?: Map<string, Array<{ name: string; shortcut: string }>> };
  };
}

interface Command {
  extensionId: string;
  extensionName: string;
  name: string;
  description: string;
  /** Electron accelerator from `suggested_key` for this platform; '' if none or not usable here. */
  suggested: string;
  /** What the menu binds: `suggested`, or '' when its keys are taken. */
  accelerator: string;
  takenBy?: string;
}

const isMac = process.platform === 'darwin';
const EXECUTE_ACTION = new Set(['_execute_action', '_execute_browser_action', '_execute_page_action']);
const OURS = 'Sygn';
/** Distance of a popup opened by its shortcut from the window's right edge. */
const POPUP_MARGIN = 8;

/** `suggested_key` is per platform, falling back to `default`. */
const PLATFORM = isMac ? 'mac' : process.platform === 'win32' ? 'windows' : process.platform === 'linux' ? 'linux' : 'default';

/** Electron's default accelerators of the menu roles in setupMenu (lowercased role names). */
const ROLE_ACCELERATORS: Record<string, string | undefined> = {
  undo: 'CmdOrCtrl+Z',
  redo: process.platform === 'win32' ? 'Ctrl+Y' : 'Shift+CmdOrCtrl+Z',
  cut: 'CmdOrCtrl+X',
  copy: 'CmdOrCtrl+C',
  paste: 'CmdOrCtrl+V',
  pasteandmatchstyle: isMac ? 'Cmd+Alt+Shift+V' : 'Ctrl+Shift+V',
  selectall: 'CmdOrCtrl+A',
  quit: process.platform === 'win32' ? undefined : 'CmdOrCtrl+Q',
  hide: 'Cmd+H',
  hideothers: 'Cmd+Alt+H',
  minimize: 'CmdOrCtrl+M',
  close: 'CmdOrCtrl+W',
  resetzoom: 'CmdOrCtrl+0',
  zoomin: 'CmdOrCtrl+Plus',
  zoomout: 'CmdOrCtrl+-',
  togglefullscreen: isMac ? 'Ctrl+Cmd+F' : 'F11',
};

/** What the menu calls the roles above, for "⌘C is Copy" in browser://settings → Keyboard Shortcuts. */
const ROLE_LABELS: Record<string, string> = {
  undo: 'Undo', redo: 'Redo', cut: 'Cut', copy: 'Copy', paste: 'Paste', pasteandmatchstyle: 'Paste and Match Style',
  selectall: 'Select All', quit: 'Quit', hide: 'Hide', hideothers: 'Hide Others', minimize: 'Minimize',
  close: 'Close Window', resetzoom: 'Actual Size', zoomin: 'Zoom In', zoomout: 'Zoom Out', togglefullscreen: 'Full Screen',
};

/**
 * Keys the overlays handle themselves (the overlay section of hotkeyGroups.ts): a menu
 * accelerator would get them first. Alt+↑/↓ move the selected tab in the tab list.
 */
const OVERLAY_KEYS = ['CmdOrCtrl+Enter', 'CmdOrCtrl+G', 'CmdOrCtrl+Shift+G', 'CmdOrCtrl+Alt+R', 'CmdOrCtrl+Alt+C', 'Alt+Up', 'Alt+Down', removeRowAccelerator(isMac)];

/** Keys of the menu's roles and the overlays (normalized), and what has them; from the last menu built. */
const reservedKeys = new Map<string, string>();

/** What has these keys if no command may take them (src/main/keyBindings.ts): "Copy", "the overlays". */
export function reservedKeyOwner(accelerator: string): string | undefined {
  return reservedKeys.get(normalize(accelerator));
}

let host: ExtensionCommandsHost | null = null;
let commands: Command[] = [];
let rereadTimer: NodeJS.Timeout | undefined;

const internals = () => (host?.library() ?? null) as LibraryInternals | null;

/* ────── Keys ────── */

/** Chrome's key names that Electron spells differently. */
const KEY_NAMES: Record<string, string> = { Comma: ',', Period: '.', MediaPrevTrack: 'MediaPreviousTrack' };
const KEY = /^([A-Z0-9,.]|F\d{1,2}|Home|End|PageUp|PageDown|Insert|Delete|Space|Tab|Up|Down|Left|Right|Media\w+)$/;

/**
 * Chrome's `suggested_key` ("Ctrl+Shift+Y", `{ "mac": "MacCtrl+Period" }`) as an
 * Electron accelerator for this platform, or '' when it has none here. As in Chrome,
 * `Ctrl` means ⌘ on macOS and `MacCtrl` the Control key.
 */
export function toAccelerator(suggested: unknown): string {
  let spec: unknown = suggested;
  if (suggested && typeof suggested === 'object') {
    const byPlatform = suggested as Record<string, unknown>;
    spec = PLATFORM in byPlatform ? byPlatform[PLATFORM] : byPlatform.default;
  }
  if (typeof spec !== 'string' || !spec.trim()) return '';
  const parts = spec.split('+').map((p) => p.trim());
  const rawKey = parts.pop() ?? '';
  const mods = new Set<string>();
  for (const part of parts) {
    switch (part) {
      case 'Ctrl':
        mods.add(isMac ? 'Command' : 'Control');
        break;
      case 'Command':
        if (!isMac) return '';
        mods.add('Command');
        break;
      case 'MacCtrl':
        if (!isMac) return '';
        mods.add('Control');
        break;
      case 'Alt':
      case 'Shift':
        mods.add(part);
        break;
      default:
        return ''; // ChromeOS's Search, or not a modifier
    }
  }
  const key = KEY_NAMES[rawKey] ?? (rawKey.length === 1 ? rawKey.toUpperCase() : rawKey);
  if (!KEY.test(key)) return '';
  return [...['Command', 'Control', 'Alt', 'Shift'].filter((m) => mods.has(m)), key].join('+');
}

/** One spelling per key combination, to compare accelerators. */
function normalize(accelerator: string): string {
  const parts = accelerator.split('+').filter(Boolean);
  const key = (parts.pop() ?? '').toUpperCase();
  const mods = new Set(
    parts.map((part) => {
      const m = part.toLowerCase();
      if (m === 'cmdorctrl' || m === 'commandorcontrol') return isMac ? 'cmd' : 'ctrl';
      if (m === 'cmd' || m === 'command' || m === 'super' || m === 'meta') return 'cmd';
      if (m === 'ctrl' || m === 'control') return 'ctrl';
      if (m === 'option') return 'alt';
      return m;
    }),
  );
  return [...[...mods].sort(), key].join('+');
}

const MAC_SYMBOLS: Record<string, string> = { Control: '⌃', Alt: '⌥', Shift: '⇧', Command: '⌘' };

/** An accelerator from toAccelerator the way the platform writes it: "⇧⌘L", "Ctrl+Shift+L". */
export function displayShortcut(accelerator: string): string {
  if (!accelerator) return '';
  const parts = accelerator.split('+');
  const key = parts.pop() ?? '';
  if (isMac) {
    return ['Control', 'Alt', 'Shift', 'Command'].filter((m) => parts.includes(m)).map((m) => MAC_SYMBOLS[m]).join('') + key;
  }
  return [...parts.map((p) => (p === 'Control' ? 'Ctrl' : p)), key].join('+');
}

/* ────── The commands of loaded extensions ────── */

interface CommandSpec {
  description?: unknown;
  suggested_key?: unknown;
}

function readManifestCommands(extensionId: string, extensionName: string, dir: string, manifest: unknown): Command[] {
  const m = manifest as { commands?: Record<string, CommandSpec>; default_locale?: string } | undefined;
  if (!m?.commands || typeof m.commands !== 'object') return [];
  const t = localizer(dir, m);
  return Object.entries(m.commands).map(([name, spec]) => {
    const description = typeof spec?.description === 'string' ? t(spec.description) : '';
    return {
      extensionId,
      extensionName: t(extensionName),
      name,
      description: description || (EXECUTE_ACTION.has(name) ? 'Activate the extension' : name),
      suggested: toAccelerator(spec?.suggested_key),
      accelerator: '',
    };
  });
}

function readCommands() {
  commands = session.defaultSession.extensions
    .getAllExtensions()
    .flatMap((ext) => readManifestCommands(ext.id, ext.name, ext.path, ext.manifest));
}

/** Start following extensions as they load and unload; the menu is rebuilt through `onChange`. */
export function setupExtensionCommands(h: ExtensionCommandsHost) {
  host = h;
  const reread = () => {
    clearTimeout(rereadTimer);
    // An update unloads and loads at once: one rebuild for both.
    rereadTimer = setTimeout(() => {
      readCommands();
      host?.onChange();
    }, 50);
  };
  session.defaultSession.extensions.on('extension-loaded', reread);
  session.defaultSession.extensions.on('extension-unloaded', reread);
  readCommands();
  host.onChange();
}

/* ────── Menu ────── */

function eachItem(items: MenuItemConstructorOptions[], fn: (item: MenuItemConstructorOptions) => void) {
  for (const item of items) {
    fn(item);
    if (Array.isArray(item.submenu)) eachItem(item.submenu, fn);
  }
}

/** Give each command its suggested keys unless `template` (the rest of the menu) or an earlier extension has them. */
function assignShortcuts(template: MenuItemConstructorOptions[]) {
  const taken = new Map<string, string>();
  reservedKeys.clear();
  for (const keys of OVERLAY_KEYS) {
    taken.set(normalize(keys), OURS);
    reservedKeys.set(normalize(keys), 'a key of the overlays (find bar, lists)');
  }
  eachItem(template, (item) => {
    const keys = typeof item.accelerator === 'string' ? item.accelerator : item.role ? ROLE_ACCELERATORS[item.role.toLowerCase()] : undefined;
    if (keys) taken.set(normalize(keys), OURS);
    if (keys && item.role) reservedKeys.set(normalize(keys), ROLE_LABELS[item.role.toLowerCase()] ?? item.role);
  });
  for (const command of commands) {
    command.accelerator = '';
    command.takenBy = undefined;
    if (!command.suggested) continue;
    const key = normalize(command.suggested);
    const owner = taken.get(key);
    if (owner) {
      command.takenBy = owner;
      continue;
    }
    taken.set(key, command.extensionName);
    command.accelerator = command.suggested;
  }
  fillInGetAll();
}

/** commands.getAll reports the keys too, as in Chrome (the library always says ''). */
function fillInGetAll() {
  const map = internals()?.api?.commands?.commandMap;
  if (!(map instanceof Map)) return;
  for (const command of commands) {
    const entry = map.get(command.extensionId)?.find((e) => e.name === command.name);
    if (entry) entry.shortcut = displayShortcut(command.accelerator);
  }
}

/**
 * The "Extensions" menu: `head`, then every extension command, each with its keys
 * where they are free. `template` is the rest of the application menu, whose keys win.
 */
export function extensionCommandsMenu(
  template: MenuItemConstructorOptions[],
  head: MenuItemConstructorOptions[],
): MenuItemConstructorOptions {
  assignShortcuts(template);
  const items: MenuItemConstructorOptions[] = commands.map((command) => ({
    label: `${command.extensionName}: ${command.description}`,
    accelerator: command.accelerator || undefined,
    click: () => runCommand(command),
  }));
  return { label: 'Extensions', submenu: items.length > 0 ? [...head, { type: 'separator' }, ...items] : head };
}

/**
 * The keys each extension has here, as the platform writes them, for its icon's tooltip in the
 * title bar: the keys of `_execute_action` first (they do what a click on the icon does), then
 * the others in manifest order. As of the last menu built; extensions without keys are left out.
 */
export function extensionKeys(): Record<string, string[]> {
  const keys: Record<string, string[]> = {};
  const bound = commands.filter((c) => c.accelerator);
  const ordered = [...bound.filter((c) => EXECUTE_ACTION.has(c.name)), ...bound.filter((c) => !EXECUTE_ACTION.has(c.name))];
  for (const command of ordered) (keys[command.extensionId] ??= []).push(displayShortcut(command.accelerator));
  return keys;
}

/* ────── Running ────── */

function isOwnPage(url: string, extensionId: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'chrome-extension:' && u.host === extensionId;
  } catch {
    return false;
  }
}

/** What a click on the extension's toolbar button does, a restricted extension's grant of the page's site included (extensionMenu.ts). */
async function activateAction(win: BrowserWindow, extensionId: string) {
  if (!host) return;
  host.getManager(win)?.hideUi();
  const reloaded = await host.ensureClickAccess(win, extensionId);
  if (win.isDestroyed()) return;
  const lib = internals();
  const browserAction = lib?.api?.browserAction;
  if (!browserAction) throw new Error('electron-chrome-extensions internals changed: no api.browserAction');
  const tab = lib?.ctx?.store?.getActiveTabFromWindow(win);
  const url = tab ? browserAction.getPopupUrl(extensionId, tab.id) : undefined;
  if (url && isOwnPage(url, extensionId)) {
    const { width } = win.getContentBounds();
    openExtensionPopup({
      parent: win,
      extensionId,
      url,
      anchorRect: { x: width - POPUP_MARGIN, y: 0, width: 0, height: 0 },
      alignment: 'bottom left',
    });
    return;
  }
  // No popup: the click goes to action.onClicked.
  await host.sendActionClick(win, extensionId, reloaded);
}

function runCommand(command: Command) {
  if (!host) return;
  const focused = BrowserWindow.getFocusedWindow();
  const execute = EXECUTE_ACTION.has(command.name);
  // The keys that opened the popup close it.
  if (execute && focused && focused === extensionPopupWindow(command.extensionId)) {
    focused.close();
    return;
  }
  // From a popup (or another child window): the browser window it belongs to.
  let win: BrowserWindow | null = focused;
  while (win && !host.getManager(win)) win = win.getParentWindow();
  if (!win) return;

  if (execute) {
    activateAction(win, command.extensionId).catch((err) => console.error(`[Extensions] ${command.extensionName}: command ${command.name} failed:`, err));
    return;
  }
  const lib = internals();
  const tab = lib?.ctx?.store?.getActiveTabFromWindow(win);
  try {
    const router = lib?.ctx?.router;
    const tabs = lib?.api?.tabs;
    if (!router || !tabs) throw new Error('electron-chrome-extensions internals changed: no ctx.router / api.tabs');
    router.sendEvent(command.extensionId, 'commands.onCommand', command.name, tab ? tabs.getTabDetails(tab) : undefined);
  } catch (err) {
    console.error(`[Extensions] ${command.extensionName}: command ${command.name} failed:`, err);
  }
}

/* ────── browser://extensions ────── */

/** An extension's commands and their keys here; for one that is off, the keys it suggests. */
export function extensionShortcuts(extensionId: string, extensionName: string, dir: string, manifest: unknown, enabled: boolean): ExtensionShortcut[] {
  const own = enabled ? commands.filter((c) => c.extensionId === extensionId) : [];
  const list = own.length > 0 ? own : readManifestCommands(extensionId, extensionName, dir, manifest);
  return list.map((c) => ({
    name: c.name,
    description: c.description,
    shortcut: displayShortcut(own.length > 0 ? c.accelerator : c.suggested),
    suggested: c.takenBy ? displayShortcut(c.suggested) : undefined,
    takenBy: c.takenBy,
  }));
}
