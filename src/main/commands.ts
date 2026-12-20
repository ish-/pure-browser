import { BrowserWindow, clipboard, MenuItemConstructorOptions } from 'electron';
import { CommandId, commandSpec, commandAccelerator } from '../shared/commands';
import type { TabManager } from './TabManager';
import { stopAllAgentAccess, toggleAgentAccess } from './agentAccess';
import { sleepOtherTabs } from './tabLifecycle';

/**
 * What each command in src/shared/commands.ts does. The menu (main.ts) and the
 * command palette (`commands:run` IPC) both run commands through here.
 */

const isMac = process.platform === 'darwin';

/** What the handlers need from main.ts. */
export interface CommandHost {
  managerFor(win: BrowserWindow): TabManager | undefined;
  createWindow(): void;
  /** Flip a boolean setting and apply it, as the Settings page would. */
  toggleSetting(key: string): void;
}

interface CommandContext {
  win: BrowserWindow | null;
  manager: TabManager | undefined;
}

let host: CommandHost | null = null;

export function setupCommands(h: CommandHost) {
  host = h;
}

function copy(text: string) {
  // Electron 44+: clipboard.writeText returns a Promise
  clipboard.writeText(text).catch((err) => console.error('[commands] copy failed:', err));
}

/** `[title](url)`, with the characters that would end the text or the URL escaped. */
function markdownLink(title: string, url: string) {
  const text = (title || url).replace(/[\\[\]]/g, '\\$&');
  return `[${text}](${url.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/ /g, '%20')})`;
}

const toggle = (key: string) => () => host?.toggleSetting(key);

const HANDLERS: Record<CommandId, (ctx: CommandContext) => void> = {
  'tab.new': ({ manager }) => manager?.showOmnibar('new-tab'),
  // Browser windows close a tab; other windows (extension popups) close themselves.
  'tab.close': ({ win, manager }) => (manager ? manager.closeCurrentTab() : win?.close()),
  'tab.reopenClosed': ({ manager }) => manager?.reopenClosedTab(),
  'tab.switch': ({ manager }) => manager?.showTabSwitcher('search'),
  'tab.search': ({ manager }) => manager?.showTabSwitcher('search'),
  'tab.next': ({ manager }) => manager?.handleTabNavigate('next'),
  'tab.previous': ({ manager }) => manager?.handleTabNavigate('prev'),
  'tab.toggleMute': ({ manager }) => manager?.toggleActiveTabMute(),
  'tab.togglePin': ({ manager }) => manager?.toggleTabFlag('pin'),
  'tab.toggleKeepAwake': ({ manager }) => manager?.toggleTabFlag('keep-awake'),
  'tab.sleepOthers': ({ manager }) => manager && void sleepOtherTabs(manager),
  'agent.shareTab': ({ manager }) => manager && toggleAgentAccess(manager),
  'agent.stopAll': () => stopAllAgentAccess(),

  'page.openUrl': ({ manager }) => manager?.showOmnibar('current-tab'),
  'page.find': ({ manager }) => manager?.showFind(),
  'page.goToHeading': ({ manager }) => manager?.showTabSwitcher('search', '@'),
  'page.reload': ({ manager }) => manager?.reloadActiveTab(),
  'page.hardReload': ({ manager }) => manager?.reloadActiveTab(true),
  'page.copyUrl': ({ manager }) => {
    const tab = manager?.activeTabInfo();
    if (tab) copy(tab.url);
  },
  'page.copyMarkdownLink': ({ manager }) => {
    const tab = manager?.activeTabInfo();
    if (tab) copy(markdownLink(tab.title, tab.url));
  },

  'nav.back': ({ manager }) => manager?.goBack(),
  'nav.forward': ({ manager }) => manager?.goForward(),
  'nav.backAcrossTabs': ({ manager }) => manager?.moveInTimeline(-1),
  'nav.forwardAcrossTabs': ({ manager }) => manager?.moveInTimeline(1),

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
  'view.windowControls': toggle('showWindowControls'),

  'window.new': () => host?.createWindow(),

  'settings.images': toggle('enableImages'),
  'settings.javascript': toggle('enableJavascript'),
  'settings.doNotTrack': toggle('doNotTrack'),
  'settings.thirdPartyCookies': toggle('blockThirdPartyCookies'),
};

/** Run a command for a window (the focused one for the menu, the sender's for the palette). */
export function runCommand(id: CommandId, win: BrowserWindow | null) {
  const manager = win && host ? host.managerFor(win) : undefined;
  HANDLERS[id]({ win, manager });
}

/** A menu item for a command: its title, its hotkey, and a click that runs it in the focused window. */
export function commandMenuItem(id: CommandId, extra: MenuItemConstructorOptions = {}): MenuItemConstructorOptions {
  return {
    label: commandSpec(id).title,
    accelerator: commandAccelerator(id, isMac),
    click: () => runCommand(id, BrowserWindow.getFocusedWindow()),
    ...extra,
  };
}
