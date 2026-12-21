import { BrowserWindow, clipboard, dialog, MenuItemConstructorOptions, webContents } from 'electron';
import { CommandId, commandSpec, commandAccelerator, heldKeysOf } from '../shared/commands';
import type { TabManager } from './TabManager';
import { siteLabel, stopAllAgentAccess, toggleAgentAccess, type AgentShareResult } from './agentAccess';
import { sleepOtherTabs, sleepTabNow } from './tabLifecycle';
import { localPaths } from './localFiles';
import { titleBarModeOf } from './windowControls';

/**
 * What each command in src/shared/commands.ts does. The menu (main.ts) and the
 * command palette (`commands:run` IPC) both run commands through here.
 *
 * A command whose effect the window does not show says what it did in a notice at the
 * bottom of the window (TabManager.showToast, toast.ts): what it copied, a tab flag or a
 * setting it flipped, and that there was nothing to do (Back with no page to go back to).
 * Commands that open something, or change what is on screen, say nothing.
 */

const isMac = process.platform === 'darwin';

/** What the handlers need from main.ts. */
export interface CommandHost {
  managerFor(win: BrowserWindow): TabManager | undefined;
  createWindow(): void;
  /** A new window, as ⌘N opens it, but without a tab of its own until one is added before it loads. */
  openWindow(): BrowserWindow;
  /** The browser window that was in front before `win`, else any other. */
  previousWindow(win: BrowserWindow): BrowserWindow | undefined;
  /** Show the nth space in `win` (9: the last), or bring the window that shows it to the front. False when there is none. */
  showSpaceByNumber(win: BrowserWindow, n: number): boolean;
  /** A new unnamed space, shown in `win`. */
  newSpace(win: BrowserWindow): void;
  /** Flip a boolean setting and apply it, as the Settings page would. Returns the new value. */
  toggleSetting(key: string): boolean;
  /** A setting's value now. */
  setting(key: string): unknown;
  /** Pin or hide the title bar of `win` only (⌘⇧D). */
  toggleTitleBar(win: BrowserWindow | null): void;
}

interface CommandContext {
  win: BrowserWindow | null;
  manager: TabManager | undefined;
  /** Run by its hotkey, whose modifiers are still down: ⌘P keeps ⌘ held into the switcher. */
  byKey: boolean;
}

let host: CommandHost | null = null;

export function setupCommands(h: CommandHost) {
  host = h;
}

/** Copy `text`, then show it under `what`. */
function copy(manager: TabManager, text: string, what: string) {
  // Electron 44+: clipboard.writeText returns a Promise
  clipboard.writeText(text).then(
    () => manager.showToast(what, text),
    (err) => {
      console.error('[commands] copy failed:', err);
      manager.showToast('Could not copy to the clipboard');
    },
  );
}

/** "1 tab", "3 tabs". */
const tabs = (n: number) => `${n} ${n === 1 ? 'tab' : 'tabs'}`;

/** `[title](url)`, with the characters that would end the text or the URL escaped. */
function markdownLink(title: string, url: string) {
  const text = (title || url).replace(/[\\[\]]/g, '\\$&');
  return `[${text}](${url.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/ /g, '%20')})`;
}

/**
 * Close the DevTools that have the keyboard, docked in a tab or in a window of their own, for ⌘W.
 * A detached DevTools window is no BrowserWindow: getFocusedWindow() gives null there.
 */
function closeFocusedDevTools(): boolean {
  const target = webContents.getAllWebContents().find((wc) => !wc.isDestroyed() && wc.isDevToolsOpened() && wc.isDevToolsFocused());
  target?.closeDevTools();
  return !!target;
}

/**
 * A setting that changes nothing on screen: flip it (the command's `setting`), then say its
 * new state and what it applies to.
 */
const toggleQuietSetting = (id: CommandId, appliesTo: string) => ({ manager }: CommandContext) => {
  const spec = commandSpec(id);
  if (!host || !spec.setting) return;
  const on = host.toggleSetting(spec.setting);
  manager?.showToast(`${spec.title}: ${on ? 'on' : 'off'}`, appliesTo);
};

/** The modifiers still down when a command ran by its hotkey: ⌘ after ⌘P. */
const heldKeys = (id: CommandId) => heldKeysOf(commandAccelerator(id, isMac), isMac);

/** Copy URL / Copy as Markdown Link: of the tab in front, or of a row in the switcher's menu (`ui:copy-link`). */
export function copyLink(manager: TabManager, url: string, title: string, markdown: boolean) {
  if (markdown) copy(manager, markdownLink(title, url), 'Markdown link copied');
  else copy(manager, url, 'URL copied');
}

/** Move a tab, the active one by default, to a new window; never the window's only tab, which would close it. */
function moveToNewWindow(manager: TabManager, id?: string) {
  if (!host) return;
  if (manager.getTabsCount() < 2) return manager.showToast('This is the only tab in the window');
  const target = host.managerFor(host.openWindow());
  if (target) manager.moveTabTo(target, id);
}

/** Move a tab, the active one by default, to the window that was in front before `win`. */
function moveToOtherWindow(win: BrowserWindow, manager: TabManager, id?: string) {
  const other = host?.previousWindow(win);
  const target = other && host?.managerFor(other);
  if (!target) return manager.showToast('No other window');
  manager.moveTabTo(target, id);
}

/** What Share Tab with Agent did. */
function sayShared(manager: TabManager, shared: AgentShareResult) {
  if (shared.result === 'shared') manager.showToast('Tab shared with agents', siteLabel(shared.site));
  else if (shared.result === 'stopped') manager.showToast('Tab no longer shared with agents');
  else manager.showToast('This page cannot be shared with agents');
}

/** ⌘1 – ⌘8: the nth tab in open order; ⌘9: the last one. */
const selectTab = (n: number) => ({ manager }: CommandContext) => {
  if (manager && !manager.selectTabByNumber(n)) manager.showToast(`No tab ${n}`);
};

/** ⌃1 – ⌃8: the nth space; ⌃9: the last one. */
const selectSpace = (n: number) => ({ win, manager }: CommandContext) => {
  if (win && manager && host && !host.showSpaceByNumber(win, n)) manager.showToast(`No space ${n}`);
};

const HANDLERS: Record<CommandId, (ctx: CommandContext) => void> = {
  'tab.new': ({ manager }) => manager?.showOmnibar('new-tab'),
  // Focused DevTools close first; then browser windows close a tab, other windows (extension popups) themselves.
  'tab.close': ({ win, manager }) => {
    if (closeFocusedDevTools()) return;
    if (manager) manager.closeCurrentTab();
    else win?.close();
  },
  'tab.reopenClosed': ({ manager }) => {
    if (manager && !manager.reopenClosedTab()) manager.showToast('No closed tabs to reopen');
  },
  'tab.openFile': ({ win, manager }) => {
    if (!win || !manager) return;
    void dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] }).then(({ canceled, filePaths }) => {
      if (!canceled && !win.isDestroyed()) manager.openFilesAndLinks(localPaths(filePaths));
    });
  },
  'tab.switch': ({ manager, byKey }) => manager?.showTabSwitcher('search', '', byKey ? heldKeys('tab.switch') : []),
  'tab.search': ({ manager, byKey }) => manager?.showTabSwitcher('search', '', byKey ? heldKeys('tab.search') : []),
  'tab.next': ({ manager }) => manager?.handleTabNavigate('next'),
  'tab.previous': ({ manager }) => manager?.handleTabNavigate('prev'),
  'tab.select1': selectTab(1),
  'tab.select2': selectTab(2),
  'tab.select3': selectTab(3),
  'tab.select4': selectTab(4),
  'tab.select5': selectTab(5),
  'tab.select6': selectTab(6),
  'tab.select7': selectTab(7),
  'tab.select8': selectTab(8),
  'tab.select9': selectTab(9),
  'tab.toggleMute': ({ manager }) => {
    const muted = manager?.toggleActiveTabMute();
    if (muted !== undefined) manager!.showToast(muted ? 'Tab muted' : 'Tab unmuted');
  },
  // Undefined while the switcher is open: its selected row took the command and shows it.
  'tab.togglePin': ({ manager }) => {
    const pinned = manager?.toggleTabFlag('pin');
    if (pinned !== undefined) manager!.showToast(pinned ? 'Tab pinned' : 'Tab unpinned');
  },
  'tab.toggleKeepAwake': ({ manager }) => {
    const awake = manager?.toggleTabFlag('keep-awake');
    if (awake !== undefined) manager!.showToast(awake ? 'Tab kept awake' : 'Tab can sleep again');
  },
  'tab.sleepOthers': ({ manager }) => {
    if (!manager) return;
    void sleepOtherTabs(manager).then((n) =>
      manager.showToast(n ? `${tabs(n)} put to sleep` : 'No other tabs can sleep now'),
    );
  },
  'tab.moveToNewWindow': ({ manager }) => {
    if (manager) moveToNewWindow(manager);
  },
  'tab.moveToWindow': ({ win, manager }) => {
    if (manager && win) moveToOtherWindow(win, manager);
  },
  'agent.shareTab': ({ manager }) => {
    if (manager) sayShared(manager, toggleAgentAccess(manager));
  },
  'agent.stopAll': ({ manager }) => {
    const n = stopAllAgentAccess();
    manager?.showToast(n ? `Stopped sharing ${tabs(n)} with agents` : 'No tabs are shared with agents');
  },

  'page.openUrl': ({ manager }) => manager?.showOmnibar('current-tab'),
  'page.find': ({ manager }) => manager?.showFind(),
  'page.goToHeading': ({ manager }) => manager?.showTabSwitcher('search', '@'),
  'page.reload': ({ manager }) => manager?.reloadActiveTab(),
  'page.hardReload': ({ manager }) => manager?.reloadActiveTab(true),
  'page.copyUrl': ({ manager }) => {
    const tab = manager?.activeTabInfo();
    if (tab) copyLink(manager!, tab.url, tab.title, false);
  },
  'page.copyMarkdownLink': ({ manager }) => {
    const tab = manager?.activeTabInfo();
    if (tab) copyLink(manager!, tab.url, tab.title, true);
  },
  'page.siteSettings': ({ manager }) => {
    if (manager && !manager.openSiteSettings()) manager.showToast('This page has no site settings');
  },

  // The title bar, hidden by default, is the only place that shows Back disabled.
  'nav.back': ({ manager }) => {
    if (manager && !manager.goBack()) manager.showToast('No page to go back to');
  },
  'nav.forward': ({ manager }) => {
    if (manager && !manager.goForward()) manager.showToast('No page to go forward to');
  },
  'nav.backAcrossTabs': ({ manager }) => {
    if (manager && !manager.moveInTimeline(-1)) manager.showToast('Nothing further back across tabs');
  },
  'nav.forwardAcrossTabs': ({ manager }) => {
    if (manager && !manager.moveInTimeline(1)) manager.showToast('Nothing further forward across tabs');
  },

  'view.commandPalette': ({ manager }) => manager?.showTabSwitcher('search', '>'),
  'view.history': ({ manager }) => manager?.showHistory(),
  'view.downloads': ({ manager }) => manager?.showDownloads(),
  'view.extensions': ({ manager }) => manager?.showExtensions(),
  'view.extensionsPage': ({ manager }) => manager?.openTab('browser://extensions'),
  'view.taskManager': ({ manager }) => manager?.showTaskManager(),
  'view.settings': ({ manager }) => manager?.showSettings(),
  'view.home': ({ manager }) => manager?.showHome(),
  'view.devTools': ({ manager }) => manager?.toggleDevTools(),
  'view.console': ({ manager }) => manager?.showConsole(),
  'view.windowControls': ({ win }) => host?.toggleTitleBar(win),

  'window.new': () => host?.createWindow(),

  'space.new': ({ win, manager }) => {
    if (win && manager) host?.newSpace(win);
  },
  'space.select1': selectSpace(1),
  'space.select2': selectSpace(2),
  'space.select3': selectSpace(3),
  'space.select4': selectSpace(4),
  'space.select5': selectSpace(5),
  'space.select6': selectSpace(6),
  'space.select7': selectSpace(7),
  'space.select8': selectSpace(8),
  'space.select9': selectSpace(9),

  // webRequest listeners (syncWebRequestHandlers in main.ts) see only new requests; initTabView reads enableJavascript.
  'settings.images': toggleQuietSetting('settings.images', 'Pages loaded from now on'),
  'settings.javascript': toggleQuietSetting('settings.javascript', 'Tabs opened from now on'),
  'settings.doNotTrack': toggleQuietSetting('settings.doNotTrack', 'Pages loaded from now on'),
  'settings.thirdPartyCookies': toggleQuietSetting('settings.thirdPartyCookies', 'Pages loaded from now on'),
};

/** The state in a window of the commands that flip something of it (`windowToggle`). */
const WINDOW_STATES: Partial<Record<CommandId, (win: BrowserWindow) => boolean>> = {
  'view.windowControls': (win) => titleBarModeOf(win) === 'pinned',
};

/** On or off, for the palette in `win`: the setting of each `setting` command, the window's own state of each `windowToggle` one. */
export function commandStates(win: BrowserWindow | null): Partial<Record<CommandId, boolean>> {
  const states: Partial<Record<CommandId, boolean>> = {};
  for (const id of Object.keys(HANDLERS) as CommandId[]) {
    const { setting } = commandSpec(id);
    const windowState = WINDOW_STATES[id];
    if (setting) states[id] = !!host?.setting(setting);
    else if (windowState) states[id] = !!win && windowState(win);
  }
  return states;
}

/**
 * Run a command for a window (the focused one for the menu, the sender's for the palette).
 * @param byKey Run by its hotkey (the menu item's `triggeredByAccelerator`), not by a click or the palette.
 */
export function runCommand(id: CommandId, win: BrowserWindow | null, byKey = false) {
  const manager = win && host ? host.managerFor(win) : undefined;
  HANDLERS[id]({ win, manager, byKey });
}

/**
 * A tab's right-click menu in the switcher (TabSwitcher.tsx, `tab:action`): what the commands above
 * do to the tab in front, done to the row's tab of the window's space, with the same notices. The
 * row's own calls do the rest (pin, mute, keep awake, close, move to a space), `ui:copy-link` copies.
 */
const TAB_ACTIONS = {
  reload: (_win: BrowserWindow, manager: TabManager, id: string) => manager.reloadTab(id),
  // The row dims once it sleeps: only a tab that stays awake says why
  sleep: (_win: BrowserWindow, manager: TabManager, id: string) => {
    void sleepTabNow(manager, id).then((why) => why && manager.showToast('This tab cannot sleep now', why));
  },
  'share-with-agents': (_win: BrowserWindow, manager: TabManager, id: string) => {
    const wc = manager.tabWebContents(id);
    sayShared(manager, wc ? toggleAgentAccess(manager, wc) : { result: 'unavailable' });
  },
  // The switcher closes first: the tab shows in the other window, which comes to the front
  'move-to-new-window': (_win: BrowserWindow, manager: TabManager, id: string) => {
    manager.hideUi();
    moveToNewWindow(manager, id);
  },
  'move-to-other-window': (win: BrowserWindow, manager: TabManager, id: string) => {
    manager.hideUi();
    moveToOtherWindow(win, manager, id);
  },
  'site-settings': (_win: BrowserWindow, manager: TabManager, id: string) => {
    if (!manager.openSiteSettings(id)) manager.showToast('This page has no site settings');
  },
};

export type TabAction = keyof typeof TAB_ACTIONS;

/** Run a tab action of the switcher's menu in `win` on its tab `tabId`; anything else is ignored. */
export function runTabAction(action: unknown, win: BrowserWindow, tabId: string) {
  const manager = host?.managerFor(win);
  if (!manager?.hasTab(tabId) || typeof action !== 'string' || !Object.hasOwn(TAB_ACTIONS, action)) return;
  TAB_ACTIONS[action as TabAction](win, manager, tabId);
}

/** A menu item for a command: its title, its hotkey, and a click that runs it in the focused window. */
export function commandMenuItem(id: CommandId, extra: MenuItemConstructorOptions = {}): MenuItemConstructorOptions {
  return {
    label: commandSpec(id).title,
    accelerator: commandAccelerator(id, isMac),
    // `event` is missing when a test calls the item's click() (docs/EXTENSIONS.md §6)
    click: (_item, _win, event) => runCommand(id, BrowserWindow.getFocusedWindow(), event?.triggeredByAccelerator === true),
    ...extra,
  };
}
