import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { injectBrowserAction } from 'electron-chrome-extensions/browser-action';

import type { FindOptions, FindResult } from '../main/findInPage';
import type { TitleBarAction } from '../main/windowControls';
import type { TabInfo } from '../main/TabManager';
import type { Decision, PermissionDefault, SitePermissionEntry, SitePermissionRow } from '../main/sitePermissions';
import type { SiteDataInfo, SiteDataKind, SiteDetails } from '../main/siteData';
import type { OutlineItem, OutlineResult } from '../main/pageOutline';
import type { DownloadAction, DownloadEntry, DownloadsDelta } from '../main/downloads';
import type { ExtensionDetails } from '../main/installedExtensions';
import type { ExtensionUpdatesState } from '../main/extensionUpdates';
import type { AuthPromptInfo } from '../main/httpAuth';
import type { TaskEntry, TaskKind, TaskProcess } from '../main/tasks';
import type { AgentConnectInfo } from '../main/mcpServer';
import type { DefaultBrowserStatus } from '../main/defaultBrowser';
import type { ArchivedTabInfo } from '../main/tabArchive';
import type { SpaceRowInfo, SpaceTabInfo } from '../main/spaces';
import type { KeyBindingResult, KeyBindings } from '../shared/commands';
import type { EngineSuggestion, SearchEnginesInfo } from '../shared/searchEngines';
import type { OmniboxAnswer } from '../main/extensionOmnibox';
import type { TabAction } from '../main/commands';

export type { FindOptions, FindResult, TabInfo, SitePermissionEntry, OutlineItem, OutlineResult };
export type { Decision, PermissionDefault, SitePermissionRow, SiteDataInfo, SiteDataKind, SiteDetails };
export type { DownloadAction, DownloadEntry, DownloadsDelta };
export type { ExtensionDetails, ExtensionUpdatesState };
export type { AuthPromptInfo };
export type { TaskEntry, TaskKind, TaskProcess };
export type { ArchivedTabInfo };
export type { SpaceRowInfo, SpaceTabInfo };
export type { AgentConnectInfo };
export type { DefaultBrowserStatus };
export type { TabAction };
export type { EngineSuggestion, SearchEnginesInfo, OmniboxAnswer };
export type UiMode = 'hidden' | 'omnibar' | 'tab-switcher' | 'history' | 'extensions' | 'find' | 'auth' | 'tasks';

/** The page in the overlay: its inset from the overlay's edges (the page border, 0 without one) and its corner radius, in px. */
export interface PageFrame {
  inset: number;
  radius: number;
}
/** What main asks the open switcher to do: Ctrl+Tab's moves, and Pin / Keep Awake on the selected row. */
export type TabSwitcherAction = 'next' | 'prev' | 'select' | 'toggle-pin' | 'toggle-keep-awake';

/** An item of a list's own right-click menu (browserAPI.showContextMenu). */
export type ContextMenuItem =
  | { type: 'separator' }
  | {
      type?: undefined;
      id: string;
      label: string;
      enabled?: boolean;
      /** Shown only: the list handles its keys itself */
      accelerator?: string;
      /** A check mark before it */
      checked?: boolean;
      /** `#rrggbb`: a swatch of that colour before the label */
      color?: string;
      /** A submenu instead: its items, one level deep (`id` is then unused) */
      submenu?: ContextMenuItem[];
    };

export interface ExtensionInfo {
  id: string;
  name: string;
  version: string;
  hasAction: boolean;
}

/** One extension action as reported by electron-chrome-extensions (`browserAction.getState`). */
export interface ExtensionActionState {
  id: string;
  title?: string;
  popup?: string;
  text?: string;
  color?: string;
  iconModified?: number;
  tabs: Record<string, { title?: string; popup?: string; text?: string; color?: string; iconModified?: number }>;
}

export interface BrowserActionState {
  activeTabId?: number;
  actions: ExtensionActionState[];
}

export interface BrowserActionActivateDetails {
  eventType: 'click' | 'contextmenu';
  extensionId: string;
  tabId: number;
  alignment?: string;
  anchorRect: { x: number; y: number; width: number; height: number };
}

// Exposes window.browserAction (extension actions, popups, badges) to the main world.
injectBrowserAction();

export interface HistoryEntry {
  id: string;
  url: string;
  title: string;
  visitTime: number;
  visitCount: number;
}

let homeDir: string | undefined;

contextBridge.exposeInMainWorld('browserAPI', {
  // Receives state from Main
  onModeChanged: (callback: (mode: UiMode, payload?: any) => void) => {
    ipcRenderer.on('update-ui-mode', (_event, mode, payload) => callback(mode, payload));
  },
  onPageFrame: (callback: (frame: PageFrame) => void) => {
    ipcRenderer.on('page-frame', (_event, frame) => callback(frame));
  },
  onTabsUpdated: (callback: (tabs: TabInfo[]) => void) => {
    ipcRenderer.on('update-tabs', (_event, tabs) => callback(tabs));
  },
  onTabSwitcherAction: (callback: (action: TabSwitcherAction) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, action: TabSwitcherAction) => callback(action);
    ipcRenderer.on('tab-switcher-action', listener);
    return () => { ipcRenderer.removeListener('tab-switcher-action', listener); };
  },

  // The switcher's row of spaces, see src/main/spaces.ts
  onSpacesUpdated: (callback: (spaces: SpaceRowInfo[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, spaces: SpaceRowInfo[]) => callback(spaces);
    ipcRenderer.on('update-spaces', listener);
    return () => { ipcRenderer.removeListener('update-spaces', listener); };
  },
  spacesList: (): Promise<SpaceRowInfo[]> => ipcRenderer.invoke('spaces:list'),
  spacesTabs: (): Promise<SpaceTabInfo[]> => ipcRenderer.invoke('spaces:tabs'),
  spacesShow: (id: string) => ipcRenderer.send('spaces:show', id),
  spacesNew: () => ipcRenderer.send('spaces:new'),
  spacesEdit: (id: string, changes: { name?: string; icon?: string; color?: string }) => ipcRenderer.send('spaces:edit', id, changes),
  spacesDelete: (id: string) => ipcRenderer.send('spaces:delete', id),
  spacesMove: (id: string, beforeId: string | null) => ipcRenderer.send('spaces:move', id, beforeId),
  moveTabToSpace: (tabId: string, spaceId: string) => ipcRenderer.send('tab:move-to-space', tabId, spaceId),
  showEmojiPanel: () => ipcRenderer.send('ui:emoji-panel'),

  openUrl: (url: string) => ipcRenderer.send('open-url', url),
  openUrlInBackground: (url: string) => ipcRenderer.send('open-url-background', url),
  // The home folder, for paths typed as ~/… (src/renderer/search/resolveInput.ts). Asked once.
  homeDir: (): string => (homeDir ??= ipcRenderer.sendSync('app:home-dir') as string),
  navigateActiveTab: (url: string) => ipcRenderer.send('navigate-active-tab', url),
  switchTab: (tabId: string) => ipcRenderer.send('switch-tab', tabId),
  closeCurrentTab: () => ipcRenderer.send('close-current-tab'),
  closeTab: (tabId: string) => ipcRenderer.send('close-tab', tabId),
  toggleTabMute: (tabId: string) => ipcRenderer.send('toggle-tab-mute', tabId),
  setTabPinned: (tabId: string, pinned: boolean) => ipcRenderer.send('tab:set-pinned', tabId, pinned),
  setTabKeepAwake: (tabId: string, on: boolean) => ipcRenderer.send('tab:set-keep-awake', tabId, on),
  moveTab: (tabId: string, beforeId: string | null, pinned: boolean) => ipcRenderer.send('tab:move', tabId, beforeId, pinned),
  // A tab's right-click menu in the switcher (src/main/commands.ts runTabAction)
  tabAction: (tabId: string, action: TabAction) => ipcRenderer.send('tab:action', tabId, action),
  copyLink: (url: string, title: string, markdown: boolean) => ipcRenderer.send('ui:copy-link', url, title, markdown),
  hideUi: () => ipcRenderer.send('hide-ui'),
  authSubmit: (username: string, password: string) => ipcRenderer.send('auth:submit', username, password),

  // History APIs
  historyGetAll: (startTime?: number, endTime?: number): Promise<HistoryEntry[]> =>
    ipcRenderer.invoke('history:get-all', startTime, endTime),
  historySearch: (query: string, limit?: number): Promise<HistoryEntry[]> =>
    ipcRenderer.invoke('history:search', query, limit),
  historyDelete: (ids: string[]) => ipcRenderer.send('history:delete', ids),
  historyClear: () => ipcRenderer.send('history:clear'),
  showHistory: () => ipcRenderer.send('show-history'),

  // Settings APIs
  showSettings: () => ipcRenderer.send('show-settings'),
  settingsGet: (): Promise<Record<string, any>> => ipcRenderer.invoke('settings:get'),
  settingsSet: (key: string, value: any) => ipcRenderer.send('settings:set', key, value),
  settingsReset: () => ipcRenderer.send('settings:reset'),
  settingsClearBrowsingData: () => ipcRenderer.send('settings:clear-browsing-data'),
  settingsChooseDownloadPath: () => ipcRenderer.send('settings:choose-download-path'),
  onDownloadPathChosen: (callback: (path: string) => void) => {
    ipcRenderer.on('settings:download-path-chosen', (_event, p) => callback(p));
  },
  onSettingChanged: (callback: (key: string, value: any) => void) => {
    ipcRenderer.on('settings:changed', (_event, key, value) => callback(key, value));
  },
  // browser://settings → General: Default browser (src/main/defaultBrowser.ts)
  defaultBrowserStatus: (): Promise<DefaultBrowserStatus> => ipcRenderer.invoke('default-browser:status'),
  makeDefaultBrowser: (): Promise<DefaultBrowserStatus> => ipcRenderer.invoke('default-browser:make'),

  // Search engines and shortcuts (src/shared/searchEngines.ts); an extension's shortcut (src/main/extensionOmnibox.ts)
  searchEngines: (): Promise<SearchEnginesInfo> => ipcRenderer.invoke('search:engines'),
  searchSuggest: (engineId: string, text: string): Promise<EngineSuggestion[] | null> => ipcRenderer.invoke('search:suggest', engineId, text),
  omniboxStart: (extensionId: string): Promise<string | null> => ipcRenderer.invoke('omnibox:start', extensionId),
  omniboxInput: (extensionId: string, text: string): Promise<OmniboxAnswer> => ipcRenderer.invoke('omnibox:input', extensionId, text),
  omniboxEnter: (extensionId: string, text: string, intent: 'new-tab' | 'current-tab' | 'background-tab') =>
    ipcRenderer.send('omnibox:enter', extensionId, text, intent),
  omniboxCancel: (extensionId: string) => ipcRenderer.send('omnibox:cancel', extensionId),

  // Site permissions
  permissionsList: (): Promise<SitePermissionEntry[]> => ipcRenderer.invoke('permissions:list'),
  permissionsSet: (origin: string, key: string, decision: Decision | null) =>
    ipcRenderer.send('permissions:set', origin, key, decision),
  permissionsClear: () => ipcRenderer.send('permissions:clear'),
  onPermissionsChanged: (callback: () => void) => {
    ipcRenderer.on('permissions:changed', () => callback());
  },

  // browser://site-settings: one site's permissions and data (src/main/siteData.ts)
  siteDetails: (origin: string): Promise<SiteDetails | null> => ipcRenderer.invoke('site:details', origin),
  siteClear: (origin: string, kinds: SiteDataKind[]): Promise<SiteDataInfo | null> => ipcRenderer.invoke('site:clear', origin, kinds),
  siteResetPermissions: (origin: string) => ipcRenderer.send('site:reset-permissions', origin),

  // Archived tabs (Cmd+P, browser://settings → Performance), see src/main/tabArchive.ts
  archivedTabs: (): Promise<ArchivedTabInfo[]> => ipcRenderer.invoke('archive:list'),
  restoreArchivedTab: (id: string) => ipcRenderer.send('archive:restore', id),
  removeArchivedTab: (id: string) => ipcRenderer.send('archive:remove', id),
  clearArchivedTabs: () => ipcRenderer.send('archive:clear'),

  // Downloads (browser://downloads), see src/main/downloads.ts
  downloadsList: (): Promise<DownloadEntry[]> => ipcRenderer.invoke('downloads:list'),
  downloadsAction: (id: string, action: DownloadAction) => ipcRenderer.send('downloads:action', id, action),
  downloadsClear: () => ipcRenderer.send('downloads:clear'),
  onDownloadsChanged: (callback: (delta: DownloadsDelta) => void) => {
    ipcRenderer.on('downloads:changed', (_event, delta) => callback(delta));
  },

  // Extensions APIs
  showExtensions: () => ipcRenderer.send('show-extensions'),
  extensionsList: (): Promise<ExtensionInfo[]> => ipcRenderer.invoke('extensions:list'),
  extensionsOpenPopup: (extensionId: string, popupPath: string, anchorRect?: BrowserActionActivateDetails['anchorRect'], alignment?: string) =>
    ipcRenderer.send('extensions:open-popup', extensionId, popupPath, anchorRect, alignment),
  extensionsRemove: (id: string): Promise<ExtensionInfo[]> => ipcRenderer.invoke('extensions:remove', id),
  extensionsClick: (extensionId: string) => ipcRenderer.send('extensions:click', extensionId),
  extensionMenu: (extensionId: string, anchorRect?: BrowserActionActivateDetails['anchorRect']) =>
    ipcRenderer.send('extensions:menu', extensionId, anchorRect),
  // browser://extensions, see src/main/installedExtensions.ts
  extensionsInstalled: (): Promise<ExtensionDetails[]> => ipcRenderer.invoke('extensions:installed'),
  extensionsSetEnabled: (id: string, enabled: boolean): Promise<ExtensionDetails[]> =>
    ipcRenderer.invoke('extensions:set-enabled', id, enabled),
  extensionsUninstall: (id: string): Promise<ExtensionDetails[]> => ipcRenderer.invoke('extensions:uninstall', id),
  extensionsSetSiteAccess: (id: string, mode: 'click' | 'all'): Promise<ExtensionDetails[]> =>
    ipcRenderer.invoke('extensions:set-site-access', id, mode),
  extensionsAddSite: (id: string, site: string): Promise<ExtensionDetails[]> => ipcRenderer.invoke('extensions:add-site', id, site),
  extensionsRemoveSite: (id: string, rule: string, untilQuit: boolean): Promise<ExtensionDetails[]> =>
    ipcRenderer.invoke('extensions:remove-site', id, rule, untilQuit),
  extensionsSetHidden: (id: string, hidden: boolean): Promise<ExtensionDetails[]> => ipcRenderer.invoke('extensions:set-hidden', id, hidden),
  // Updates, see src/main/extensionUpdates.ts
  extensionsUpdates: (): Promise<ExtensionUpdatesState> => ipcRenderer.invoke('extensions:updates'),
  extensionsCheckUpdates: (): Promise<ExtensionUpdatesState> => ipcRenderer.invoke('extensions:check-updates'),
  extensionsInstallUpdate: (id: string): Promise<ExtensionUpdatesState> => ipcRenderer.invoke('extensions:install-update', id),
  extensionsSetAutoUpdate: (id: string, on: boolean): Promise<ExtensionUpdatesState> =>
    ipcRenderer.invoke('extensions:set-auto-update', id, on),
  extensionsOpenOptions: (id: string) => ipcRenderer.send('extensions:open-options', id),
  extensionsShowInFolder: (id: string) => ipcRenderer.send('extensions:show-in-folder', id),
  onExtensionsChanged: (callback: () => void) => {
    ipcRenderer.on('extensions:changed', () => callback());
  },

  // Title bar strip (titleBarPage.ts): this preload also runs in the window's own webContents, which hosts it.
  // Main accepts these from that webContents only.
  titleBarAction: (action: TitleBarAction) => ipcRenderer.send('titlebar:action', action),
  /** A right click on the page's title and URL in the strip: Site Settings, Copy URL… (main.ts). */
  titleBarPageMenu: () => ipcRenderer.send('titlebar:page-menu'),
  titleBarExtensionPopup: (extensionId: string, popupPath: string, anchorRect: BrowserActionActivateDetails['anchorRect']) =>
    ipcRenderer.send('titlebar:extension-popup', extensionId, popupPath, anchorRect),

  // Find in page (the bar is the 'find' overlay mode; the engine runs in the active tab)
  findQuery: (query: string, opts: FindOptions): Promise<FindResult> => ipcRenderer.invoke('find:query', query, opts),
  findStep: (direction: 1 | -1): Promise<FindResult> => ipcRenderer.invoke('find:step', direction),
  findActivate: (): Promise<void> => ipcRenderer.invoke('find:activate'),

  // Command palette: ids of src/shared/commands.ts
  runCommand: (id: string) => ipcRenderer.send('commands:run', id),
  commandStates: (): Promise<Record<string, boolean>> => ipcRenderer.invoke('commands:states'),

  // The user's hotkeys (src/main/keyBindings.ts)
  keyBindingsGet: (): Promise<KeyBindings> => ipcRenderer.invoke('keybindings:get'),
  keyBindingSet: (id: string, accelerator: string | null): Promise<KeyBindingResult> =>
    ipcRenderer.invoke('keybindings:set', id, accelerator),
  keyBindingReset: (id?: string): Promise<KeyBindingResult> => ipcRenderer.invoke('keybindings:reset', id),
  keyBindingRecord: (): Promise<string | null> => ipcRenderer.invoke('keybindings:record'),
  keyBindingRecordCancel: () => ipcRenderer.send('keybindings:record-cancel'),
  onKeyBindingsChanged: (callback: (bindings: KeyBindings) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, bindings: KeyBindings) => callback(bindings);
    ipcRenderer.on('keybindings:changed', listener);
    return () => { ipcRenderer.removeListener('keybindings:changed', listener); };
  },

  // Go to Heading (the engine runs in the active tab, see pageOutline.ts)
  outlineList: (): Promise<OutlineResult> => ipcRenderer.invoke('outline:list'),
  outlinePreview: (index: number) => ipcRenderer.send('outline:preview', index),
  outlineAccept: (index: number, copyLink: boolean) => ipcRenderer.send('outline:accept', index, copyLink),
  outlineCancel: () => ipcRenderer.send('outline:cancel'),

  // Task manager (overlay mode 'tasks'), see src/main/tasks.ts
  tasksSample: (): Promise<TaskProcess[]> => ipcRenderer.invoke('tasks:sample'),
  tasksOpen: (tabId: string) => ipcRenderer.send('tasks:open', tabId),
  tasksEnd: (pid: number, created: number): Promise<boolean> => ipcRenderer.invoke('tasks:end', pid, created),
  tasksCloseTab: (tabId: string) => ipcRenderer.send('tasks:close-tab', tabId),

  // A list's own right-click menu (the overlay shows no default one, see src/main/contextMenu.ts)
  showContextMenu: (items: ContextMenuItem[]): Promise<string | null> => ipcRenderer.invoke('ui:context-menu', items),

  // Agents over MCP, see src/main/mcpServer.ts
  agentConnectInfo: (): Promise<AgentConnectInfo> => ipcRenderer.invoke('agent:connect-info'),
});

// Task manager (src/main/tasks.ts): this process's footprint and V8 heap, which only it can ask for.
// Same handler in preload-tab and preload-extension-compat: preloads cannot share a chunk.
ipcRenderer.on('tasks:measure', async (_event, id: number) => {
  const memory = await process.getProcessMemoryInfo().catch(() => undefined);
  const heap = process.getHeapStatistics();
  ipcRenderer.send('tasks:measured', id, { pid: process.pid, footprintKb: memory?.private, jsAllocatedKb: heap.totalHeapSize, jsUsedKb: heap.usedHeapSize });
});

// A browser:// page tells main when it has drawn a frame after its tab was shown, as preload-tab
// does for web pages (TabManager.pendingShow). Only tabs get 'tab:shown'.
ipcRenderer.on('tab:shown', () => {
  requestAnimationFrame(() => requestAnimationFrame(() => ipcRenderer.send('tab:frame')));
});

// Files and links dropped on the overlay, a browser:// page, the title bar strip or the page border
// open in new tabs, as on a web page (src/preload/fileDrop.ts, which this copies: preloads cannot
// share a chunk). Our pages take no drops of their own, so nothing waits for the page to decide.
// A link dropped on a text field is inserted there, as Chromium does.
{
  let draggingFromHere = false;
  window.addEventListener('dragstart', (e) => { if (e.isTrusted) draggingFromHere = true; }, true);
  window.addEventListener('dragend', () => { draggingFromHere = false; }, true);
  const ours = (e: DragEvent) => {
    const types = e.dataTransfer?.types ?? [];
    const files = types.includes('Files');
    if (!e.isTrusted || draggingFromHere || !(files || types.includes('text/uri-list'))) return false;
    const target = e.composedPath()[0];
    if (target instanceof HTMLInputElement && target.type === 'file') return false;
    return files || !(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
      || (target instanceof HTMLElement && target.isContentEditable));
  };
  window.addEventListener('dragover', (e) => {
    if (e.defaultPrevented || !ours(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = 'copy';
  });
  window.addEventListener('drop', (e) => {
    if (e.defaultPrevented || !ours(e)) return;
    e.preventDefault();
    const dt = e.dataTransfer!;
    const paths = Array.from(dt.files).map(f => webUtils.getPathForFile(f)).filter(Boolean);
    const urls = paths.length ? [] : dt.getData('text/uri-list').split(/\r?\n/).map(l => l.trim()).filter(l => /^https?:\/\//i.test(l));
    if (paths.length || urls.length) ipcRenderer.send('files:dropped', { paths, urls });
  });
}

// Add TypeScript definition for window
declare global {
  interface Window {
    browserAPI: {
      onModeChanged: (callback: (mode: UiMode, payload?: any) => void) => void;
      /** Where the page lies in the overlay, inside the page border (TabManager.sendPageFrame). */
      onPageFrame: (callback: (frame: PageFrame) => void) => void;
      onTabsUpdated: (callback: (tabs: TabInfo[]) => void) => void;
      /** Keys main sends to the open switcher (Ctrl+Tab, Pin / Unpin Tab). Returns the unsubscribe: the switcher mounts on every open. */
      onTabSwitcherAction?: (callback: (action: TabSwitcherAction) => void) => () => void;
      /** The row of spaces changed (a space added, renamed, deleted, or shown in another window). Returns the unsubscribe. */
      onSpacesUpdated?: (callback: (spaces: SpaceRowInfo[]) => void) => () => void;
      /** Every space, as this window's row shows it. */
      spacesList: () => Promise<SpaceRowInfo[]>;
      /** The tabs of the other spaces, for ⌘P's search; `tasksOpen` opens one. */
      spacesTabs: () => Promise<SpaceTabInfo[]>;
      /** Show a space in this window; one another window shows brings that window to the front. */
      spacesShow: (id: string) => void;
      /** A new unnamed space, shown in this window. */
      spacesNew: () => void;
      /** Name a space (empty: unnamed again), give it an icon, an emoji (empty: none), or a colour (#rrggbb, empty: none). */
      spacesEdit: (id: string, changes: { name?: string; icon?: string; color?: string }) => void;
      /** Delete a space; ⌘⇧T brings it back. */
      spacesDelete: (id: string) => void;
      /** Put a space before another in the row (null: last); ⌃1 – ⌃9 follow. */
      spacesMove: (id: string, beforeId: string | null) => void;
      /** Move a tab of this window's space to another space, with its page (TabManager.moveTabTo). */
      moveTabToSpace: (tabId: string, spaceId: string) => void;
      /** The system's emoji picker, which types into the focused field (macOS and Windows; nothing elsewhere). */
      showEmojiPanel: () => void;
      openUrl: (url: string) => void;
      /** A new tab behind the current one, with the background-tab notice; hides the overlay. */
      openUrlInBackground: (url: string) => void;
      /** The user's home folder, for paths typed as ~/…. */
      homeDir: () => string;
      navigateActiveTab: (url: string) => void;
      switchTab: (tabId: string) => void;
      closeCurrentTab: () => void;
      /** Close any tab; closing the active one keeps the overlay open. */
      closeTab: (tabId: string) => void;
      toggleTabMute: (tabId: string) => void;
      /** Pin a tab (first in Cmd+P, never archived, Cmd+W unloads it), or unpin it. */
      setTabPinned: (tabId: string, pinned: boolean) => void;
      /** Keep a tab awake (runs as if in front, never sleeps), or let it sleep again. */
      setTabKeepAwake: (tabId: string, on: boolean) => void;
      /** Move a tab before `beforeId` (null: last in its section), pinning or unpinning it on the way. */
      moveTab: (tabId: string, beforeId: string | null, pinned: boolean) => void;
      /** What a command does to the tab in front, done to this tab of the window's space: its menu in the switcher. */
      tabAction: (tabId: string, action: TabAction) => void;
      /** Copy URL, or Copy as Markdown Link, of any page, with the commands' notice. */
      copyLink: (url: string, title: string, markdown: boolean) => void;
      hideUi: () => void;
      /** Sign In in the HTTP authentication prompt (UiMode 'auth'). */
      authSubmit: (username: string, password: string) => void;
      // History
      historyGetAll: (startTime?: number, endTime?: number) => Promise<HistoryEntry[]>;
      historySearch: (query: string, limit?: number) => Promise<HistoryEntry[]>;
      historyDelete: (ids: string[]) => void;
      historyClear: () => void;
      showHistory: () => void;
      // Settings
      showSettings: () => void;
      settingsGet: () => Promise<Record<string, any>>;
      settingsSet: (key: string, value: any) => void;
      settingsReset: () => void;
      settingsClearBrowsingData: () => void;
      settingsChooseDownloadPath: () => void;
      onDownloadPathChosen: (callback: (path: string) => void) => void;
      /** A setting changed outside the Settings page, e.g. from the View menu. */
      onSettingChanged: (callback: (key: string, value: any) => void) => void;
      /** Whether Sygn is the system's default browser, and whether it can become it. */
      defaultBrowserStatus: () => Promise<DefaultBrowserStatus>;
      /** Asks macOS to make Sygn the default browser; macOS asks the user to confirm. */
      makeDefaultBrowser: () => Promise<DefaultBrowserStatus>;
      /** The engines with their shortcuts, the default one, and the extensions' shortcuts. */
      searchEngines: () => Promise<SearchEnginesInfo>;
      /** The engine's suggestions for the text (src/main/searchSuggest.ts); null when there are none to show. */
      searchSuggest: (engineId: string, text: string) => Promise<EngineSuggestion[] | null>;
      /** The omnibar went into an extension's shortcut (onInputStarted); its default suggestion's description. */
      omniboxStart: (extensionId: string) => Promise<string | null>;
      /** onInputChanged: the extension's suggestions for the text, null when it did not answer or newer text came. */
      omniboxInput: (extensionId: string, text: string) => Promise<OmniboxAnswer>;
      /** onInputEntered, with the text or the chosen row's content; hides the overlay. */
      omniboxEnter: (extensionId: string, text: string, intent: 'new-tab' | 'current-tab' | 'background-tab') => void;
      /** onInputCancelled: left the shortcut without Enter. */
      omniboxCancel: (extensionId: string) => void;
      // Site permissions
      permissionsList: () => Promise<SitePermissionEntry[]>;
      /** Change a decision (it is then remembered), or forget it with null. */
      permissionsSet: (origin: string, key: string, decision: Decision | null) => void;
      permissionsClear: () => void;
      /** A site decided in a prompt, or another page changed the list. */
      onPermissionsChanged: (callback: () => void) => void;
      siteDetails: (origin: string) => Promise<SiteDetails | null>;
      siteClear: (origin: string, kinds: SiteDataKind[]) => Promise<SiteDataInfo | null>;
      siteResetPermissions: (origin: string) => void;
      // Archived tabs
      /** Tabs closed into the archive (src/main/tabLifecycle.ts), newest first. */
      archivedTabs: () => Promise<ArchivedTabInfo[]>;
      /** Open an archived tab again in this window, where it was. */
      restoreArchivedTab: (id: string) => void;
      removeArchivedTab: (id: string) => void;
      clearArchivedTabs: () => void;
      // Downloads
      /** Every listed download, newest first. */
      downloadsList: () => Promise<DownloadEntry[]>;
      downloadsAction: (id: string, action: DownloadAction) => void;
      /** Forget every download that is not running; the files stay. */
      downloadsClear: () => void;
      /** Entries that were added or changed, and ids that were removed. */
      onDownloadsChanged: (callback: (delta: DownloadsDelta) => void) => void;
      // Extensions
      showExtensions: () => void;
      extensionsList: () => Promise<ExtensionInfo[]>;
      extensionsOpenPopup: (extensionId: string, popupPath: string, anchorRect?: BrowserActionActivateDetails['anchorRect'], alignment?: string) => void;
      extensionsRemove: (id: string) => Promise<ExtensionInfo[]>;
      /**
       * A click on an extension without a popup: action.onClicked. A restricted extension first
       * gets the page's site until quit (src/main/extensionMenu.ts).
       */
      extensionsClick: (extensionId: string) => void;
      /**
       * The extension's menu (its items, site access, Options…): below `anchorRect` when the title
       * bar strip asks (strip coordinates), else at the pointer.
       */
      extensionMenu: (extensionId: string, anchorRect?: BrowserActionActivateDetails['anchorRect']) => void;
      // browser://extensions
      /** Every installed extension, on or off, by name. */
      extensionsInstalled: () => Promise<ExtensionDetails[]>;
      /** Turn an extension on or off; resolves with the new list, rejects if its files could not be moved. */
      extensionsSetEnabled: (id: string, enabled: boolean) => Promise<ExtensionDetails[]>;
      /** Remove an extension, on or off, with its files. */
      extensionsUninstall: (id: string) => Promise<ExtensionDetails[]>;
      /**
       * Site access as in the extension's menu (src/main/extensionSiteAccess.ts): when you click it
       * (no allowed sites) or on all sites. Restarts the extension if it is on.
       */
      extensionsSetSiteAccess: (id: string, mode: 'click' | 'all') => Promise<ExtensionDetails[]>;
      /** Allow a site: example.com, *.example.com or a URL; rejects with what is wrong with it. */
      extensionsAddSite: (id: string, site: string) => Promise<ExtensionDetails[]>;
      /** Take away an allowed site, or (`untilQuit`) one a click gave it. */
      extensionsRemoveSite: (id: string, rule: string, untilQuit: boolean) => Promise<ExtensionDetails[]>;
      /** Leave its icon out of the title bar strip, or show it again. */
      extensionsSetHidden: (id: string, hidden: boolean) => Promise<ExtensionDetails[]>;
      /** Offered updates, Auto-update options and Google's flags, from the last check. */
      extensionsUpdates: () => Promise<ExtensionUpdatesState>;
      /** Ask the Web Store now; installs nothing but what Auto-update allows. Skips extensions that are off. */
      extensionsCheckUpdates: () => Promise<ExtensionUpdatesState>;
      /** Install the offered update now; rejects with the reason it could not. */
      extensionsInstallUpdate: (id: string) => Promise<ExtensionUpdatesState>;
      extensionsSetAutoUpdate: (id: string, on: boolean) => Promise<ExtensionUpdatesState>;
      /** Open the extension's options page in a new tab (only while it is on). */
      extensionsOpenOptions: (id: string) => void;
      extensionsShowInFolder: (id: string) => void;
      /** An extension was installed, removed, updated, turned on or off; or the update state changed. */
      onExtensionsChanged: (callback: () => void) => void;
      // Title bar strip
      titleBarAction: (action: TitleBarAction) => void;
      titleBarPageMenu: () => void;
      /** Open an extension's popup below its icon; the rect is in strip coordinates. */
      titleBarExtensionPopup: (extensionId: string, popupPath: string, anchorRect: BrowserActionActivateDetails['anchorRect']) => void;
      // Find in page
      findQuery: (query: string, opts: FindOptions) => Promise<FindResult>;
      findStep: (direction: 1 | -1) => Promise<FindResult>;
      findActivate: () => Promise<void>;
      // Command palette
      /** Close the overlay and run a command of src/shared/commands.ts. */
      runCommand: (id: string) => void;
      /** On or off for the toggles among the commands: their settings, and the state of this window's own (the title bar). */
      commandStates: () => Promise<Record<string, boolean>>;
      // Hotkeys (browser://settings → Keyboard Shortcuts)
      /** The commands whose keys differ from the defaults: accelerator, or null for none. */
      keyBindingsGet?: () => Promise<KeyBindings>;
      /** Give a command these keys (taken from the command that has them), or none (null). */
      keyBindingSet?: (id: string, accelerator: string | null) => Promise<KeyBindingResult>;
      /** Put back a command's default keys; without an id, every command's. */
      keyBindingReset?: (id?: string) => Promise<KeyBindingResult>;
      /** The next keys pressed in this page, which neither the page nor the menu gets; null on Escape. */
      keyBindingRecord?: () => Promise<string | null>;
      keyBindingRecordCancel?: () => void;
      onKeyBindingsChanged?: (callback: (bindings: KeyBindings) => void) => () => void;
      // Go to Heading
      /** Start a session in the active tab and list its headings. */
      outlineList: () => Promise<OutlineResult>;
      /** Scroll the page to a heading (scrolled back if the session is cancelled). */
      outlinePreview: (index: number) => void;
      /** Go to a heading, end the session and close the overlay; optionally copy the heading's URL. */
      outlineAccept: (index: number, copyLink: boolean) => void;
      /** End the session without choosing: the page scrolls back. */
      outlineCancel: () => void;
      // Task manager
      /** Every process of the app with its tasks, memory and CPU (CPU since the previous call). */
      tasksSample: () => Promise<TaskProcess[]>;
      /** Close the overlay and switch to a tab, in the window that shows its space; a space no window shows comes into this one. */
      tasksOpen: (tabId: string) => void;
      /** End a process of the last sample; false if it cannot be ended or has changed. */
      tasksEnd: (pid: number, created: number) => Promise<boolean>;
      /** Close a tab of any space (a pinned one unloads); the overlay stays open. */
      tasksCloseTab: (tabId: string) => void;
      /** A native menu at the pointer; resolves with the chosen item's id, or null. */
      showContextMenu: (items: ContextMenuItem[]) => Promise<string | null>;
      // Agents over MCP
      /** The command that connects Claude Code to this profile, and whether the server listens. */
      agentConnectInfo: () => Promise<AgentConnectInfo>;
    };
    /** Injected by electron-chrome-extensions/browser-action. Partition '_self' = this page's session. */
    browserAction?: {
      getState: (partition: string) => Promise<BrowserActionState>;
      activate: (partition: string, details: BrowserActionActivateDetails) => Promise<void>;
      addEventListener: (name: 'update', listener: (state: BrowserActionState) => void) => void;
      removeEventListener: (name: 'update', listener: (state: BrowserActionState) => void) => void;
      addObserver: (partition: string) => void;
      removeObserver: (partition: string) => void;
    };
  }
}
