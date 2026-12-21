import { CommandId, removeRowAccelerator } from '@/shared/commands';
import { accelerator } from '@/renderer/keyBindings';

/**
 * The shortcut cheat sheet shown on browser://home.
 *
 * Menu hotkeys come from the command registry (src/shared/commands.ts) through
 * `keysOf`, with the user's bindings: call hotkeyGroups() where the list follows them. Keep in
 * sync by hand only:
 * - the keydown handlers of the overlays (FindBar, Omnibar, TabSwitcher, QuickOpen, Extensions);
 * - Electron's default accelerators for the menu roles we use (zoom, full screen).
 *
 * Keys use Electron's accelerator syntax ('CmdOrCtrl+Shift+E') and are turned into
 * platform symbols by `formatAccelerator`.
 */

export const isMac = navigator.platform.startsWith('Mac');

/** The hotkeys of registry commands on this platform, with the user's bindings. Reactive. */
const keysOf = (...ids: CommandId[]): string[] =>
  ids.map((id) => accelerator(id)).filter((k): k is string => k !== undefined);

/** Keys as one piece of text: "⇧⌘P" on macOS, "Ctrl+Shift+P" elsewhere. */
export const keysText = (accelerator: string) => formatAccelerator(accelerator).join(isMac ? '' : '+');

/** A command's keys as text, with the user's bindings; undefined for none. Reactive. */
export function commandKeysText(id: CommandId): string | undefined {
  const acc = accelerator(id);
  return acc ? keysText(acc) : undefined;
}

/** The modifiers of ⌘1 – ⌘9 as text ("⌘", "Ctrl"), which held in the tab list show the numbers. */
function tabNumberModifiers(): string | undefined {
  const acc = accelerator('tab.select1');
  if (!acc) return undefined;
  const parts = formatAccelerator(acc);
  return parts.slice(0, -1).join(isMac ? '' : '+') || undefined;
}

export interface Hotkey {
  /** Accelerators that do the same thing (or a pair such as back / forward). */
  keys: string[];
  /** Shown instead of keys for things that are not keys, e.g. a trackpad gesture. */
  gesture?: string;
  label: string;
  /** One of the keys to learn first: bold, at the top of its group. */
  main?: boolean;
}

export interface HotkeyGroup {
  title: string;
  items: Hotkey[];
}

/** The cheat sheet. Reactive: it follows the user's bindings. */
export const hotkeyGroups = (): HotkeyGroup[] => [
  {
    title: 'Go',
    items: [
      { keys: keysOf('tab.new'), label: 'New tab', main: true },
      { keys: keysOf('page.openUrl'), label: 'Open URL or search in this tab', main: true },
      { keys: keysOf('tab.openFile'), label: 'Open a file in a new tab (or drop it on the window)' },
      { keys: keysOf('nav.back', 'nav.forward'), label: 'Back / forward' },
      ...(isMac ? [{ keys: [], gesture: 'Two-finger swipe', label: 'Back / forward' }] : []),
      // The window's timeline of places, tab switches included (TabManager.moveInTimeline).
      { keys: keysOf('nav.backAcrossTabs', 'nav.forwardAcrossTabs'), label: 'Back / forward through recent places' },
      // The swipe of preload-tab.ts with ⌥ held.
      ...(isMac ? [{ keys: [], gesture: '⌥ + two-finger swipe', label: 'Back / forward through recent places' }] : []),
      { keys: keysOf('page.reload'), label: 'Reload' },
      { keys: keysOf('page.hardReload'), label: 'Reload, bypassing the cache' },
    ],
  },
  {
    title: 'Tabs',
    items: [
      { keys: keysOf('tab.switch', 'tab.search'), label: 'Search open tabs', main: true },
      { keys: keysOf('agent.shareTab'), label: 'Share the tab with AI agents (MCP), or stop', main: true },
      { keys: keysOf('tab.togglePin'), label: 'Pin / unpin tab', main: true },
      { keys: keysOf('tab.next', 'tab.previous'), label: 'Cycle recent tabs' },
      {
        keys: keysOf('tab.select1', 'tab.select8'),
        label: tabNumberModifiers() ? `Tab 1 – 8 (hold ${tabNumberModifiers()} in the tab list to see them)` : 'Tab 1 – 8',
      },
      { keys: keysOf('tab.select9'), label: 'Last tab' },
      { keys: keysOf('tab.close'), label: 'Close tab' },
      { keys: keysOf('tab.reopenClosed'), label: 'Reopen closed tab' },
      { keys: keysOf('window.new'), label: 'New window' },
      // A window shows one space at a time (src/main/spaces.ts).
      { keys: keysOf('space.select1', 'space.select8'), label: 'Space 1 – 8' },
      { keys: keysOf('space.select9'), label: 'Last space' },
      // The Window menu's Close role, re-bound in setupMenu (main.ts) off Close Tab's Ctrl+W.
      ...(isMac ? [] : [{ keys: ['Ctrl+Shift+W'], label: 'Close window' }]),
    ],
  },
  {
    title: 'Page',
    items: [
      { keys: keysOf('view.windowControls'), label: 'Title bar', main: true },
      { keys: keysOf('page.find'), label: 'Find in page' },
      // A key of the find bar, beside the key that opens it.
      { keys: ['CmdOrCtrl+Enter'], label: 'Click the match' },
      { keys: keysOf('page.goToHeading'), label: 'Go to heading' },
      { keys: ['CmdOrCtrl+Plus', 'CmdOrCtrl+-'], label: 'Zoom in / out' },
      { keys: ['CmdOrCtrl+0'], label: 'Actual size' },
      { keys: [isMac ? 'Ctrl+Cmd+F' : 'F11'], label: 'Full screen' },
      { keys: keysOf('view.devTools'), label: 'Developer tools' },
      { keys: keysOf('view.console'), label: 'JavaScript console' },
    ],
  },
  {
    title: 'Panels',
    items: [
      { keys: keysOf('view.commandPalette'), label: 'All commands', main: true },
      { keys: keysOf('view.history'), label: 'History' },
      { keys: keysOf('view.downloads'), label: 'Downloads' },
      { keys: keysOf('view.extensions'), label: 'Extensions' },
      { keys: keysOf('view.taskManager'), label: 'Task manager' },
      { keys: keysOf('view.settings'), label: 'Settings' },
      { keys: ['Esc'], label: 'Close the panel' },
    ],
  },
  {
    title: commandKeysText('tab.switch') ? `In the ${commandKeysText('tab.switch')} box, start with` : 'In the tab search box, start with',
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
      { keys: ['CmdOrCtrl+Alt+R'], label: 'Regular expression', main: true },
      { keys: ['Enter', 'CmdOrCtrl+G'], label: 'Next match' },
      { keys: ['Shift+Enter', 'CmdOrCtrl+Shift+G'], label: 'Previous match' },
      { keys: ['CmdOrCtrl+Alt+C'], label: 'Match case' },
    ],
  },
  {
    title: 'Lists',
    items: [
      { keys: ['Up', 'Down'], label: 'Move the selection' },
      { keys: ['Enter'], label: 'Open the selected item' },
      { keys: ['Tab'], label: 'Complete the URL from history' },
      { keys: ['Tab'], label: 'After a search engine shortcut (go, wi…): search with that engine' },
      { keys: ['CmdOrCtrl+Enter'], label: 'Omnibar: open in a background tab' },
      { keys: ['/'], label: 'Search in the recent-tabs list' },
      { keys: [removeRowAccelerator(isMac)], label: 'Remove the selected extension' },
    ],
  },
];

/** Modifier display order: macOS uses ⌃⌥⇧⌘, other platforms Ctrl+Alt+Shift. */
const MODIFIER_ORDER = ['Ctrl', 'Alt', 'Shift', 'Cmd'];

const MAC_SYMBOLS: Record<string, string> = {
  Cmd: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧',
  Enter: '⏎', Backspace: '⌫', Delete: '⌦', Escape: 'Esc', Up: '↑', Down: '↓', Left: '←', Right: '→', Plus: '+', '-': '−',
};

const OTHER_SYMBOLS: Record<string, string> = {
  Escape: 'Esc', Up: '↑', Down: '↓', Left: '←', Right: '→', Plus: '+', '-': '−',
};

/** 'CmdOrCtrl+Shift+E' → ['⇧', '⌘', 'E'] on macOS, ['Ctrl', 'Shift', 'E'] elsewhere. */
export function formatAccelerator(accelerator: string): string[] {
  const parts = accelerator.split('+').map((p) => (p === 'CmdOrCtrl' ? (isMac ? 'Cmd' : 'Ctrl') : p));
  const modifiers = MODIFIER_ORDER.filter((m) => parts.includes(m));
  const rest = parts.filter((p) => !MODIFIER_ORDER.includes(p));
  const symbols = isMac ? MAC_SYMBOLS : OTHER_SYMBOLS;
  return [...modifiers, ...rest].map((p) => symbols[p] ?? p);
}
