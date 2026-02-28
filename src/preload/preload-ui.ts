import { contextBridge, ipcRenderer } from 'electron';

export type UiMode = 'hidden' | 'omnibar' | 'tab-switcher' | 'home' | 'history';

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

  // Navigation gesture visual feedback
  onNavGesture: (callback: (data: { direction: 'back' | 'forward'; ratio: number }) => void) => {
    ipcRenderer.on('nav-gesture-progress', (_event, data) => callback(data));
  },
  onNavGestureCancel: (callback: () => void) => {
    ipcRenderer.on('nav-gesture-cancel', () => callback());
  },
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
      // Navigation gesture
      onNavGesture: (callback: (data: { direction: 'back' | 'forward'; ratio: number }) => void) => void;
      onNavGestureCancel: (callback: () => void) => void;
    };
  }
}
