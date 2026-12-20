import { CommandId, commandAccelerator, removeRowAccelerator } from '@/shared/commands';

/**
 * The shortcut cheat sheet shown on browser://home.
 *
 * Menu hotkeys come from the command registry (src/shared/commands.ts) through
 * `keysOf`. Keep in sync by hand only:
 * - the keydown handlers of the overlays (FindBar, Omnibar, TabSwitcher, QuickOpen, Extensions);
 * - Electron's default accelerators for the menu roles we use (zoom, full screen).
 *
 * Keys use Electron's accelerator syntax ('CmdOrCtrl+Shift+E') and are turned into
 * platform symbols by `formatAccelerator`.
 */

export const isMac = navigator.platform.startsWith('Mac');

/** The hotkeys of registry commands on this platform. */
const keysOf = (...ids: CommandId[]): string[] =>
  ids.map((id) => commandAccelerator(id, isMac)).filter((k): k is string => k !== undefined);

export interface Hotkey {
  /** Accelerators that do the same thing (or a pair such as back / forward). */
  keys: string[];
  /** Shown instead of keys for things that are not keys, e.g. a trackpad gesture. */
  gesture?: string;
  label: string;
}

export interface HotkeyGroup {
  title: string;
  items: Hotkey[];
}

export const HOTKEY_GROUPS: HotkeyGroup[] = [
  {
    title: 'Go',
    items: [
      { keys: keysOf('tab.new'), label: 'New tab' },
      { keys: keysOf('page.openUrl'), label: 'Open URL or search in this tab' },
      { keys: keysOf('nav.back', 'nav.forward'), label: 'Back / forward' },
      ...(isMac ? [{ keys: [], gesture: 'Two-finger swipe', label: 'Back / forward' }] : []),
      { keys: keysOf('nav.backAcrossTabs', 'nav.forwardAcrossTabs'), label: 'Back / forward across tabs' },
      { keys: keysOf('page.reload'), label: 'Reload' },
      { keys: keysOf('page.hardReload'), label: 'Reload, bypassing the cache' },
    ],
  },
  {
    title: 'Tabs',
    items: [
      { keys: keysOf('tab.next', 'tab.previous'), label: 'Cycle recent tabs' },
      { keys: keysOf('tab.switch', 'tab.search'), label: 'Search open tabs' },
      { keys: keysOf('tab.close'), label: 'Close tab' },
      { keys: keysOf('tab.togglePin'), label: 'Pin / unpin tab' },
      { keys: keysOf('tab.reopenClosed'), label: 'Reopen closed tab' },
      { keys: keysOf('window.new'), label: 'New window' },
      // The Window menu's Close role, re-bound in setupMenu (main.ts) off Close Tab's Ctrl+W.
      ...(isMac ? [] : [{ keys: ['Ctrl+Shift+W'], label: 'Close window' }]),
      { keys: keysOf('agent.shareTab'), label: 'Share the tab with AI agents (MCP), or stop' },
    ],
  },
  {
    title: 'Page',
    items: [
      { keys: keysOf('page.find'), label: 'Find in page' },
      { keys: keysOf('page.goToHeading'), label: 'Go to heading' },
      { keys: ['CmdOrCtrl+Plus', 'CmdOrCtrl+-'], label: 'Zoom in / out' },
      { keys: ['CmdOrCtrl+0'], label: 'Actual size' },
      { keys: [isMac ? 'Ctrl+Cmd+F' : 'F11'], label: 'Full screen' },
      { keys: keysOf('view.windowControls'), label: 'Title bar' },
      { keys: keysOf('view.devTools'), label: 'Developer tools' },
      { keys: keysOf('view.console'), label: 'JavaScript console' },
    ],
  },
  {
    title: 'Panels',
    items: [
      { keys: keysOf('view.commandPalette'), label: 'All commands' },
      { keys: keysOf('view.history'), label: 'History' },
      { keys: keysOf('view.downloads'), label: 'Downloads' },
      { keys: keysOf('view.extensions'), label: 'Extensions' },
      { keys: keysOf('view.taskManager'), label: 'Task manager' },
      { keys: keysOf('view.settings'), label: 'Settings' },
      { keys: ['Esc'], label: 'Close the panel' },
    ],
  },
  {
    title: `In the ${isMac ? '⌘P' : 'Ctrl+P'} box, start with`,
    items: [
      { keys: ['>'], label: 'Commands' },
      { keys: ['@'], label: 'Headings in this page' },
      { keys: ['#'], label: 'History' },
      { keys: ['?'], label: 'The list of these' },
      { keys: ['CmdOrCtrl+Enter'], label: 'Heading: go and copy its link' },
    ],
  },
  {
    title: 'Find bar',
    items: [
      { keys: ['Enter', 'CmdOrCtrl+G'], label: 'Next match' },
      { keys: ['Shift+Enter', 'CmdOrCtrl+Shift+G'], label: 'Previous match' },
      { keys: ['CmdOrCtrl+Enter'], label: 'Click the match' },
      { keys: ['CmdOrCtrl+Alt+R'], label: 'Regular expression' },
      { keys: ['CmdOrCtrl+Alt+C'], label: 'Match case' },
    ],
  },
  {
    title: 'Lists',
    items: [
      { keys: ['Up', 'Down'], label: 'Move the selection' },
      { keys: ['Enter'], label: 'Open the selected item' },
      { keys: ['Tab'], label: 'Complete the URL from history' },
      { keys: ['/'], label: 'Search in the recent-tabs list' },
      { keys: [removeRowAccelerator(isMac)], label: 'Remove the selected extension' },
    ],
  },
];

/** Modifier display order: macOS uses ⌃⌥⇧⌘, other platforms Ctrl+Alt+Shift. */
const MODIFIER_ORDER = ['Ctrl', 'Alt', 'Shift', 'Cmd'];

const MAC_SYMBOLS: Record<string, string> = {
  Cmd: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧',
  Enter: '⏎', Backspace: '⌫', Escape: 'Esc', Up: '↑', Down: '↓', Plus: '+', '-': '−',
};

const OTHER_SYMBOLS: Record<string, string> = {
  Escape: 'Esc', Up: '↑', Down: '↓', Plus: '+', '-': '−',
};

/** 'CmdOrCtrl+Shift+E' → ['⇧', '⌘', 'E'] on macOS, ['Ctrl', 'Shift', 'E'] elsewhere. */
export function formatAccelerator(accelerator: string): string[] {
  const parts = accelerator.split('+').map((p) => (p === 'CmdOrCtrl' ? (isMac ? 'Cmd' : 'Ctrl') : p));
  const modifiers = MODIFIER_ORDER.filter((m) => parts.includes(m));
  const rest = parts.filter((p) => !MODIFIER_ORDER.includes(p));
  const symbols = isMac ? MAC_SYMBOLS : OTHER_SYMBOLS;
  return [...modifiers, ...rest].map((p) => symbols[p] ?? p);
}
