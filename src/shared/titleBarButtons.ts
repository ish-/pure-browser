import type { CommandId } from './commands';

/**
 * The buttons of the title bar strip (src/main/titleBarPage.ts), left to right, with what
 * their tooltips say: the label with the command's hotkey, then what the button is for.
 * browser://settings lists them with a checkbox each (Appearance → Title bar buttons);
 * the ones unchecked are in the setting `titleBarHiddenButtons`.
 *
 * Not listed, always shown: the URL and title, the button for extension updates and
 * Google's flags, and outside macOS the window buttons.
 *
 * Pure data, imported by the main process and the renderer alike.
 */

export type TitleBarButtonId =
  | 'tabs' | 'new-tab' | 'pin-tab' | 'back' | 'forward' | 'reload' | 'close-tab'
  | 'extension-icons' | 'search-tabs' | 'history' | 'downloads' | 'extensions' | 'settings' | 'pin-title-bar';

export interface TitleBarButtonSpec {
  /** The element's id in the strip, and what `titleBarHiddenButtons` holds. */
  id: TitleBarButtonId;
  label: string;
  /** The tooltip's second line, and the Settings list's. */
  what: string;
  /** Whose hotkey the tooltip shows. */
  command?: CommandId;
  /** The tooltip while the button's state is on: the tab or the title bar pinned, a page loading, Back closing the tab. `command: null`: no hotkey then. */
  on?: { label: string; what: string; command?: CommandId | null };
}

export const TITLE_BAR_BUTTONS: readonly TitleBarButtonSpec[] = [
  { id: 'tabs', label: 'Tabs', what: 'Your open tabs, pinned ones first: switch to another', command: 'tab.switch' },
  { id: 'new-tab', label: 'New Tab', what: 'Type an address or a search to open in a new tab', command: 'tab.new' },
  {
    id: 'pin-tab',
    label: 'Pin Tab',
    what: 'Keep this tab at the top of the tab list; closing it only unloads it',
    command: 'tab.togglePin',
    on: { label: 'Unpin Tab', what: 'Put this tab back among the others' },
  },
  {
    id: 'back',
    label: 'Back',
    what: 'The previous page in this tab',
    command: 'nav.back',
    on: { label: 'Close Tab', what: 'Nothing further back: close this tab and return to the one that opened it' },
  },
  { id: 'forward', label: 'Forward', what: 'The next page in this tab', command: 'nav.forward' },
  {
    id: 'reload',
    label: 'Reload',
    what: 'Load this page again; Shift-click skips the cache',
    command: 'page.reload',
    on: { label: 'Stop', what: 'Stop loading this page', command: null },
  },
  {
    id: 'close-tab',
    label: 'Close Tab',
    what: 'Close this tab and go to the one you were on before',
    command: 'tab.close',
    on: { label: 'Close Tab', what: 'This tab is pinned: it stays in its place, unloaded, at the page it was pinned at' },
  },
  { id: 'extension-icons', label: 'Extension icons', what: 'Buttons of your extensions, with their badges and popups' },
  { id: 'search-tabs', label: 'Search Tabs', what: 'Find an open or archived tab by typing', command: 'tab.search' },
  { id: 'history', label: 'History', what: 'Pages you have visited', command: 'view.history' },
  { id: 'downloads', label: 'Downloads', what: 'Files you have downloaded', command: 'view.downloads' },
  { id: 'extensions', label: 'Extensions', what: 'Your extensions and their actions', command: 'view.extensions' },
  { id: 'settings', label: 'Settings', what: 'Search engine, appearance, privacy and more', command: 'view.settings' },
  {
    id: 'pin-title-bar',
    label: 'Pin Title Bar',
    what: 'Keep the title bar above the page instead of sliding it down over it',
    command: 'view.windowControls',
    on: { label: 'Unpin Title Bar', what: 'Hide the title bar; it slides down when the pointer reaches the top of the window' },
  },
];

export function isTitleBarButtonId(value: unknown): value is TitleBarButtonId {
  return TITLE_BAR_BUTTONS.some((b) => b.id === value);
}
