/**
 * The browser's commands, defined once for:
 * - the application menu (`setupMenu` in src/main/main.ts), which binds the hotkeys;
 * - the command palette (`>` in the Cmd+P box, or Cmd+Shift+P);
 * - the shortcut cheat sheet on browser://home (src/renderer/components/Hotkeys/hotkeyGroups.ts).
 *
 * Imported by the main process and the renderer alike. What each command does is in
 * src/main/commands.ts. The user can rebind every command in browser://settings → Keyboard
 * Shortcuts: each process installs those bindings with setKeyBindings (src/main/keyBindings.ts,
 * src/renderer/keyBindings.ts), and commandAccelerator answers with them.
 */

/** Electron accelerator syntax. An object when macOS and other platforms differ. */
export type Accelerator = string | { mac: string; other: string };

export interface CommandSpec {
  title: string;
  /** Palette prefix, as in VS Code: "Tabs: Close Tab". */
  category: string;
  accelerator?: Accelerator;
  /** Not listed in the palette: hold-to-cycle Ctrl+Tab, the palette itself. */
  hidden?: boolean;
  /** Only exists on macOS. */
  macOnly?: boolean;
  /** The boolean setting this command flips; the palette shows its state. */
  setting?: string;
  /** Flips something of the window it runs in; the palette shows its state there (commandStates in src/main/commands.ts). */
  windowToggle?: boolean;
}

export const COMMANDS = {
  'tab.new': { title: 'New Tab', category: 'Tabs', accelerator: 'CmdOrCtrl+T' },
  'tab.close': { title: 'Close Tab', category: 'Tabs', accelerator: 'CmdOrCtrl+W' },
  'tab.reopenClosed': { title: 'Reopen Closed Tab', category: 'Tabs', accelerator: 'CmdOrCtrl+Shift+T' },
  // Chrome's key. Each file in a new tab next to the current one (src/main/localFiles.ts).
  'tab.openFile': { title: 'Open File…', category: 'Tabs', accelerator: 'CmdOrCtrl+O' },
  'tab.switch': { title: 'Switch Tab', category: 'Tabs', accelerator: 'CmdOrCtrl+P' },
  'tab.search': { title: 'Search Tabs', category: 'Tabs', accelerator: 'CmdOrCtrl+E' },
  'tab.next': { title: 'Next Recent Tab', category: 'Tabs', accelerator: 'Ctrl+Tab', hidden: true },
  'tab.previous': { title: 'Previous Recent Tab', category: 'Tabs', accelerator: 'Ctrl+Shift+Tab', hidden: true },
  // Chrome's and Safari's keys: the nth tab in open order, ⌘9 the last (TabManager.selectTabByNumber).
  // Held a moment in Cmd+P, ⌘ shows each row's number (TabSwitcher).
  'tab.select1': { title: 'Go to Tab 1', category: 'Tabs', accelerator: 'CmdOrCtrl+1', hidden: true },
  'tab.select2': { title: 'Go to Tab 2', category: 'Tabs', accelerator: 'CmdOrCtrl+2', hidden: true },
  'tab.select3': { title: 'Go to Tab 3', category: 'Tabs', accelerator: 'CmdOrCtrl+3', hidden: true },
  'tab.select4': { title: 'Go to Tab 4', category: 'Tabs', accelerator: 'CmdOrCtrl+4', hidden: true },
  'tab.select5': { title: 'Go to Tab 5', category: 'Tabs', accelerator: 'CmdOrCtrl+5', hidden: true },
  'tab.select6': { title: 'Go to Tab 6', category: 'Tabs', accelerator: 'CmdOrCtrl+6', hidden: true },
  'tab.select7': { title: 'Go to Tab 7', category: 'Tabs', accelerator: 'CmdOrCtrl+7', hidden: true },
  'tab.select8': { title: 'Go to Tab 8', category: 'Tabs', accelerator: 'CmdOrCtrl+8', hidden: true },
  'tab.select9': { title: 'Go to Last Tab', category: 'Tabs', accelerator: 'CmdOrCtrl+9', hidden: true },
  'tab.toggleMute': { title: 'Mute / Unmute Tab', category: 'Tabs' },
  // Pinned tabs come first in Cmd+P and never get archived: TabManager.setPinned
  'tab.togglePin': { title: 'Pin / Unpin Tab', category: 'Tabs', accelerator: 'CmdOrCtrl+Shift+I' },
  // Runs as if in front and never sleeps: TabManager.setKeepAwake
  'tab.toggleKeepAwake': { title: 'Keep Tab Awake / Let It Sleep', category: 'Tabs' },
  // Closes the pages of the window's other tabs that may sleep now: src/main/tabLifecycle.ts
  'tab.sleepOthers': { title: 'Put Other Tabs to Sleep', category: 'Tabs' },
  // With its page, which goes on running: TabManager.moveTabTo
  'tab.moveToNewWindow': { title: 'Move Tab to New Window', category: 'Tabs' },
  // To the window that was in front before this one
  'tab.moveToWindow': { title: 'Move Tab to Other Window', category: 'Tabs' },
  // Shares the tab in front with MCP agents, or stops sharing it: src/main/agentAccess.ts
  'agent.shareTab': { title: 'Share Tab with Agent / Stop Sharing', category: 'Agent', accelerator: 'CmdOrCtrl+Shift+A' },
  'agent.stopAll': { title: 'Stop Sharing All Tabs with Agents', category: 'Agent' },

  'page.openUrl': { title: 'Open URL or Search', category: 'Page', accelerator: 'CmdOrCtrl+L' },
  'page.find': { title: 'Find in Page', category: 'Page', accelerator: 'CmdOrCtrl+F' },
  'page.goToHeading': { title: 'Go to Heading', category: 'Page', accelerator: 'CmdOrCtrl+Shift+O' },
  'page.reload': { title: 'Reload', category: 'Page', accelerator: 'CmdOrCtrl+R' },
  'page.hardReload': { title: 'Reload, Bypassing the Cache', category: 'Page', accelerator: 'CmdOrCtrl+Shift+R' },
  'page.copyUrl': { title: 'Copy URL', category: 'Page' },
  'page.copyMarkdownLink': { title: 'Copy as Markdown Link', category: 'Page' },
  // The page's permissions, cookies and cache (src/shared/siteSettings.ts); also a right click on the title bar's URL
  'page.siteSettings': { title: 'Site Settings', category: 'Page' },

  'nav.back': { title: 'Back', category: 'Navigation', accelerator: 'CmdOrCtrl+[' },
  'nav.forward': { title: 'Forward', category: 'Navigation', accelerator: 'CmdOrCtrl+]' },
  // VS Code's Go Back / Go Forward. Ctrl+- is zoom out outside macOS, hence Linux VS Code's Ctrl+Alt+-.
  'nav.backAcrossTabs': {
    title: 'Back Across Tabs',
    category: 'Navigation',
    accelerator: { mac: 'Ctrl+-', other: 'Ctrl+Alt+-' },
  },
  'nav.forwardAcrossTabs': {
    title: 'Forward Across Tabs',
    category: 'Navigation',
    accelerator: { mac: 'Ctrl+Shift+-', other: 'Ctrl+Shift+-' },
  },

  'view.commandPalette': { title: 'Show All Commands', category: 'View', accelerator: 'CmdOrCtrl+Shift+P', hidden: true },
  // Chrome's keys: ⌘Y on macOS, Ctrl+H elsewhere. Ctrl+Y is the Edit menu's Redo on Windows.
  'view.history': { title: 'History', category: 'View', accelerator: { mac: 'Cmd+Y', other: 'Ctrl+H' } },
  // Chrome's keys: ⌘⇧J on macOS, Ctrl+J elsewhere
  'view.downloads': { title: 'Downloads', category: 'View', accelerator: { mac: 'Cmd+Shift+J', other: 'Ctrl+J' } },
  'view.extensions': { title: 'Extensions', category: 'View', accelerator: 'CmdOrCtrl+Shift+E' },
  'view.extensionsPage': { title: 'Manage Extensions', category: 'View' },
  // Chrome's key on Windows and Linux (its macOS menu item has none)
  'view.taskManager': { title: 'Task Manager', category: 'View', accelerator: 'Shift+Escape' },
  'view.settings': { title: 'Settings', category: 'View', accelerator: 'CmdOrCtrl+,' },
  'view.home': { title: 'Home', category: 'View' },
  'view.devTools': { title: 'Toggle Developer Tools', category: 'View', accelerator: 'CmdOrCtrl+Alt+I' },
  // Chrome's keys: ⌥⌘J on macOS, Ctrl+Shift+J elsewhere
  'view.console': { title: 'JavaScript Console', category: 'View', accelerator: { mac: 'Cmd+Alt+J', other: 'Ctrl+Shift+J' } },
  // Each window's own (toggleTitleBar in src/main/main.ts).
  'view.windowControls': {
    title: 'Show Title Bar',
    category: 'View',
    accelerator: 'CmdOrCtrl+Shift+D',
    windowToggle: true,
  },

  'window.new': { title: 'New Window', category: 'Window', accelerator: 'CmdOrCtrl+N' },

  // A new unnamed space, shown in this window (src/main/spaces.ts)
  'space.new': { title: 'New Space', category: 'Spaces' },
  // Arc's keys on macOS: the nth space, ⌃9 the last; a space another window shows brings that window
  // to the front. Ctrl+1 – 9 is Go to Tab elsewhere, hence Alt.
  'space.select1': { title: 'Go to Space 1', category: 'Spaces', accelerator: { mac: 'Ctrl+1', other: 'Alt+1' }, hidden: true },
  'space.select2': { title: 'Go to Space 2', category: 'Spaces', accelerator: { mac: 'Ctrl+2', other: 'Alt+2' }, hidden: true },
  'space.select3': { title: 'Go to Space 3', category: 'Spaces', accelerator: { mac: 'Ctrl+3', other: 'Alt+3' }, hidden: true },
  'space.select4': { title: 'Go to Space 4', category: 'Spaces', accelerator: { mac: 'Ctrl+4', other: 'Alt+4' }, hidden: true },
  'space.select5': { title: 'Go to Space 5', category: 'Spaces', accelerator: { mac: 'Ctrl+5', other: 'Alt+5' }, hidden: true },
  'space.select6': { title: 'Go to Space 6', category: 'Spaces', accelerator: { mac: 'Ctrl+6', other: 'Alt+6' }, hidden: true },
  'space.select7': { title: 'Go to Space 7', category: 'Spaces', accelerator: { mac: 'Ctrl+7', other: 'Alt+7' }, hidden: true },
  'space.select8': { title: 'Go to Space 8', category: 'Spaces', accelerator: { mac: 'Ctrl+8', other: 'Alt+8' }, hidden: true },
  'space.select9': { title: 'Go to Last Space', category: 'Spaces', accelerator: { mac: 'Ctrl+9', other: 'Alt+9' }, hidden: true },

  'settings.images': { title: 'Load Images', category: 'Settings', setting: 'enableImages' },
  'settings.javascript': { title: 'JavaScript in New Tabs', category: 'Settings', setting: 'enableJavascript' },
  'settings.doNotTrack': { title: 'Send Do Not Track', category: 'Settings', setting: 'doNotTrack' },
  'settings.thirdPartyCookies': { title: 'Block Third-Party Cookies', category: 'Settings', setting: 'blockThirdPartyCookies' },
} satisfies Record<string, CommandSpec>;

export type CommandId = keyof typeof COMMANDS;

/** The table above, typed by its declared shape (the literal type omits optional keys). */
const SPECS: Record<CommandId, CommandSpec> = COMMANDS;

export function commandSpec(id: CommandId): CommandSpec {
  return SPECS[id];
}

export function isCommandId(value: unknown): value is CommandId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(COMMANDS, value);
}

/** The accelerator the table gives the command on this platform, if any. */
export function defaultAccelerator(id: CommandId, isMac: boolean): string | undefined {
  const acc = SPECS[id].accelerator;
  if (acc === undefined || typeof acc === 'string') return acc;
  return isMac ? acc.mac : acc.other;
}

/* ────── The user's bindings ────── */

/** Per command that differs from its default: its accelerator, or null for none. */
export type KeyBindings = Partial<Record<CommandId, string | null>>;

/** What setting a binding did (src/main/keyBindings.ts). */
export type KeyBindingResult =
  | { ok: true; /** The command that had these keys and now has none. */ tookFrom?: CommandId }
  | { ok: false; error: 'modifier' | 'invalid' }
  | { ok: false; error: 'reserved'; /** What has the keys: "Copy", "the find bar". */ owner: string };

let bindings: KeyBindings = {};

/** Install the user's bindings in this process. */
export function setKeyBindings(next: KeyBindings) {
  bindings = { ...next };
}

/** The accelerator on this platform with the user's bindings, if the command has one. */
export function commandAccelerator(id: CommandId, isMac: boolean): string | undefined {
  if (Object.prototype.hasOwnProperty.call(bindings, id)) return bindings[id] ?? undefined;
  return defaultAccelerator(id, isMac);
}

type Modifier = 'cmd' | 'ctrl' | 'alt' | 'shift';

/** An accelerator's modifiers and key on this platform: "CmdOrCtrl+Shift+t" → cmd, shift and "T". */
export function parseAccelerator(accelerator: string, isMac: boolean): { mods: Set<Modifier>; key: string } {
  const parts = accelerator.split('+');
  // "Cmd++" ends in an empty part: the key is "+"
  const last = parts.pop() ?? '';
  const key = last === '' ? 'Plus' : last.length === 1 ? last.toUpperCase() : last;
  const mods = new Set<Modifier>();
  for (const part of parts.filter(Boolean)) {
    const m = part.toLowerCase();
    if (m === 'cmdorctrl' || m === 'commandorcontrol') mods.add(isMac ? 'cmd' : 'ctrl');
    else if (m === 'cmd' || m === 'command' || m === 'super' || m === 'meta') mods.add('cmd');
    else if (m === 'ctrl' || m === 'control') mods.add('ctrl');
    else if (m === 'alt' || m === 'option') mods.add('alt');
    else if (m === 'shift') mods.add('shift');
  }
  return { mods, key };
}

/** One spelling per key combination, to compare accelerators: "alt+cmd+T". */
export function normalizeAccelerator(accelerator: string, isMac: boolean): string {
  const { mods, key } = parseAccelerator(accelerator, isMac);
  return [...[...mods].sort(), key].join('+');
}

/** Keys the recorder in src/main/keyBindings.ts produces, as Electron spells them. */
const BINDABLE_KEY = /^([A-Z0-9]|F([1-9]|1\d|2[0-4])|[-=[\];',./\\`]|Plus|Space|Tab|Enter|Backspace|Delete|Insert|Escape|Up|Down|Left|Right|Home|End|PageUp|PageDown)$/;

/**
 * Whether the keys may be a command's: a key Electron knows, with ⌘, Ctrl or Alt (plain keys and
 * Shift+key are for typing), or an F key, or Shift+Escape (Task Manager's default).
 * Elsewhere than macOS the Windows / Super key is not offered.
 */
export function checkBindable(accelerator: string, isMac: boolean): 'ok' | 'modifier' | 'invalid' {
  const { mods, key } = parseAccelerator(accelerator, isMac);
  if (!BINDABLE_KEY.test(key) || (!isMac && mods.has('cmd'))) return 'invalid';
  if (mods.has('cmd') || mods.has('ctrl') || mods.has('alt') || /^F\d+$/.test(key)) return 'ok';
  return key === 'Escape' && mods.has('shift') ? 'ok' : 'modifier';
}

/**
 * KeyboardEvent.key of the modifiers held for an accelerator, Shift left out: what a list opened
 * by it waits to see released (Ctrl+Tab), or held (⌘1 – ⌘9's numbers in the tab list).
 */
export function heldKeysOf(accelerator: string | undefined, isMac: boolean): string[] {
  if (!accelerator) return [];
  const { mods } = parseAccelerator(accelerator, isMac);
  const names: [Modifier, string][] = [['cmd', 'Meta'], ['ctrl', 'Control'], ['alt', 'Alt']];
  return names.filter(([m]) => mods.has(m)).map(([, key]) => key);
}

/** Commands shown in the palette on this platform, in table order. */
export function paletteCommands(isMac: boolean): CommandId[] {
  return (Object.keys(SPECS) as CommandId[]).filter((id) => {
    const spec = SPECS[id];
    return !spec.hidden && (!spec.macOnly || isMac);
  });
}

/**
 * Removes the selected row in the Extensions and Task Manager overlays, which handle it themselves
 * (not a menu item): ⌘⌫ on macOS; elsewhere Chrome's Shift+Delete (removing an omnibox suggestion),
 * since Ctrl+Backspace deletes a word in their search box: deleting two words would uninstall an extension.
 */
export function removeRowAccelerator(isMac: boolean): string {
  return isMac ? 'Cmd+Backspace' : 'Shift+Delete';
}

export function isRemoveRowKey(
  e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean },
  isMac: boolean,
): boolean {
  return isMac
    ? e.key === 'Backspace' && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
    : e.key === 'Delete' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
}
