import { contextBridge, ipcRenderer } from 'electron';

export type UiMode = 'hidden' | 'omnibar' | 'tab-switcher' | 'history';

export interface HistoryEntry {
  id: string;
  url: string;
  title: string;
  visitTime: number;
  visitCount: number;
}

contextBridge.exposeInMainWorld('browserAPI', {
  // Receives state from Main
  onModeChanged: (callback: (mode: UiMode, payload?: any) => void) => {
    ipcRenderer.on('update-ui-mode', (_event, mode, payload) => callback(mode, payload));
  },
  onTabsUpdated: (callback: (tabs: { id: string, title: string, url: string }[]) => void) => {
    ipcRenderer.on('update-tabs', (_event, tabs) => callback(tabs));
  },
  onTabSwitcherAction: (callback: (action: 'next' | 'prev' | 'select') => void) => {
    ipcRenderer.on('tab-switcher-action', (_event, action) => callback(action));
  },

  openUrl: (url: string) => ipcRenderer.send('open-url', url),
  navigateActiveTab: (url: string) => ipcRenderer.send('navigate-active-tab', url),
  switchTab: (tabId: string) => ipcRenderer.send('switch-tab', tabId),
  closeCurrentTab: () => ipcRenderer.send('close-current-tab'),
  hideUi: () => ipcRenderer.send('hide-ui'),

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
  getSearchUrlTemplate: (): Promise<string> => ipcRenderer.invoke('settings:search-url-template'),
});

// Add TypeScript definition for window
declare global {
  interface Window {
    browserAPI: {
      onModeChanged: (callback: (mode: UiMode, payload?: any) => void) => void;
      onTabsUpdated: (callback: (tabs: { id: string, title: string, url: string }[]) => void) => void;
      onTabSwitcherAction?: (callback: (action: 'next' | 'prev' | 'select') => void) => void;
      openUrl: (url: string) => void;
      navigateActiveTab: (url: string) => void;
      switchTab: (tabId: string) => void;
      closeCurrentTab: () => void;
      hideUi: () => void;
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
      getSearchUrlTemplate: () => Promise<string>;
    };
  }
}
