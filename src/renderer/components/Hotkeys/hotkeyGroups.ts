/**
 * The shortcut cheat sheet shown on browser://home.
 *
 * Keep in sync by hand with:
 * - the menu accelerators in `setupMenu` (src/main/main.ts);
 * - the keydown handlers of the overlays (FindBar, Omnibar, TabSwitcher, Extensions);
 * - Electron's default accelerators for the menu roles we use (zoom, full screen).
 *
 * Keys use Electron's accelerator syntax ('CmdOrCtrl+Shift+E') and are turned into
 * platform symbols by `formatAccelerator`.
 */

export const isMac = navigator.platform.startsWith('Mac');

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
      { keys: ['CmdOrCtrl+T'], label: 'New tab' },
      { keys: ['CmdOrCtrl+L'], label: 'Open URL or search in this tab' },
      { keys: ['CmdOrCtrl+[', 'CmdOrCtrl+]'], label: 'Back / forward' },
      ...(isMac ? [{ keys: [], gesture: 'Two-finger swipe', label: 'Back / forward' }] : []),
      { keys: ['CmdOrCtrl+R'], label: 'Reload' },
      { keys: ['CmdOrCtrl+Shift+R'], label: 'Reload, bypassing the cache' },
    ],
  },
  {
    title: 'Tabs',
    items: [
      { keys: ['Ctrl+Tab', 'Ctrl+Shift+Tab'], label: 'Cycle recent tabs' },
      { keys: ['CmdOrCtrl+P', 'CmdOrCtrl+E'], label: 'Search open tabs' },
      { keys: ['CmdOrCtrl+W'], label: 'Close tab' },
      { keys: ['CmdOrCtrl+N'], label: 'New window' },
    ],
  },
  {
    title: 'Page',
    items: [
      { keys: ['CmdOrCtrl+F'], label: 'Find in page' },
      { keys: ['CmdOrCtrl+Plus', 'CmdOrCtrl+-'], label: 'Zoom in / out' },
      { keys: ['CmdOrCtrl+0'], label: 'Actual size' },
      { keys: [isMac ? 'Ctrl+Cmd+F' : 'F11'], label: 'Full screen' },
      ...(isMac ? [{ keys: ['Cmd+Shift+B'], label: 'Window controls' }] : []),
      { keys: ['CmdOrCtrl+Alt+I'], label: 'Developer tools' },
    ],
  },
  {
    title: 'Panels',
    items: [
      { keys: ['CmdOrCtrl+Y'], label: 'History' },
      { keys: ['CmdOrCtrl+Shift+E'], label: 'Extensions' },
      { keys: ['CmdOrCtrl+,'], label: 'Settings' },
      { keys: ['Esc'], label: 'Close the panel' },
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
      { keys: ['CmdOrCtrl+Backspace'], label: 'Remove the selected extension' },
    ],
  },
];

/** Modifier display order: macOS uses ⌃⌥⇧⌘, other platforms Ctrl+Alt+Shift. */
const MODIFIER_ORDER = ['Ctrl', 'Alt', 'Shift', 'Cmd'];

const MAC_SYMBOLS: Record<string, string> = {
  Cmd: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧',
  Enter: '⏎', Backspace: '⌫', Up: '↑', Down: '↓', Plus: '+', '-': '−',
};

const OTHER_SYMBOLS: Record<string, string> = {
  Up: '↑', Down: '↓', Plus: '+', '-': '−',
};

/** 'CmdOrCtrl+Shift+E' → ['⇧', '⌘', 'E'] on macOS, ['Ctrl', 'Shift', 'E'] elsewhere. */
export function formatAccelerator(accelerator: string): string[] {
  const parts = accelerator.split('+').map((p) => (p === 'CmdOrCtrl' ? (isMac ? 'Cmd' : 'Ctrl') : p));
  const modifiers = MODIFIER_ORDER.filter((m) => parts.includes(m));
  const rest = parts.filter((p) => !MODIFIER_ORDER.includes(p));
  const symbols = isMac ? MAC_SYMBOLS : OTHER_SYMBOLS;
  return [...modifiers, ...rest].map((p) => symbols[p] ?? p);
}
