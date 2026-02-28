import { app, WebContentsView, BrowserWindow, ipcMain } from 'electron';
import * as path from 'path';
import { registerContextMenu } from './contextMenu';
import { HistoryManager } from './HistoryManager';

export interface TabData {
  id: string;
  url: string;
  title: string;
  view?: WebContentsView;
  navHistory: { entries: string[]; currentIndex: number };
}

export interface TabManagerState {
  tabs: Array<{ id: string; url: string; title: string; navHistory?: { entries: string[]; currentIndex: number } }>;
  openOrder: string[];
  switchHistory: string[];
  activeTabId: string | null;
}

export class TabManager {
  private tabs: Map<string, TabData> = new Map();
  private openOrder: string[] = [];       // Visual/creation order
  private switchHistory: string[] = [];   // MRU order (index 0 = most recent)
  private activeTabId: string | null = null;
  private mainWindow: BrowserWindow;
  private uiView: WebContentsView;
  private tabCounter = 0;
  public currentMode: 'hidden' | 'omnibar' | 'tab-switcher' | 'home' | 'history' = 'hidden';
  private onStateChange: () => void;
  private historyManager: HistoryManager;
  /** Tracks tab IDs currently doing a managed back/forward navigation. */
  private managedNavTabs: Set<string> = new Set();

  constructor(mainWindow: BrowserWindow, uiView: WebContentsView, onStateChange: () => void, historyManager: HistoryManager, initialState?: TabManagerState) {
    this.mainWindow = mainWindow;
    this.uiView = uiView;
    this.onStateChange = onStateChange;
    this.historyManager = historyManager;

    if (initialState && initialState.tabs.length > 0) {
      initialState.tabs.forEach(tab => {
        this.tabs.set(tab.id, {
          ...tab,
          navHistory: tab.navHistory || { entries: [tab.url], currentIndex: 0 },
        });
        const numericId = parseInt(tab.id.replace('tab-', ''));
        if (!isNaN(numericId) && numericId >= this.tabCounter) {
          this.tabCounter = numericId + 1;
        }
      });
      this.activeTabId = initialState.activeTabId;

      // Restore open order (visual order)
      if (initialState.openOrder && initialState.openOrder.length > 0) {
        this.openOrder = initialState.openOrder.filter(id => this.tabs.has(id));
      } else {
        this.openOrder = initialState.tabs.map(t => t.id);
      }

      // Restore switch history (MRU order)
      if (initialState.switchHistory && initialState.switchHistory.length > 0) {
        this.switchHistory = initialState.switchHistory.filter(id => this.tabs.has(id));
      } else {
        // Migration: derive MRU from tabs with active first
        this.switchHistory = initialState.tabs.map(t => t.id);
        if (this.activeTabId) {
          this.switchHistory = [
            this.activeTabId,
            ...this.switchHistory.filter(id => id !== this.activeTabId)
          ];
        }
      }
    }

    // Centralize resize logic here
    this.mainWindow.on('resize', () => {
      this.updateBounds();
    });
  }

  private updateBounds() {
      const bounds = this.mainWindow.getContentBounds();
      const localBounds = { x: 0, y: 0, width: bounds.width, height: bounds.height };
      
      this.uiView.setBounds(localBounds);
      
      for (const tab of this.tabs.values()) {
          if (tab.view) {
            tab.view.setBounds(localBounds);
          }
      }
  }

  private initTabView(id: string) {
    const tab = this.tabs.get(id);
    if (!tab || tab.view) return;

    console.log(`[TabManager] Initializing view for tab: ${id} (${tab.url})`);

    const view = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, '../preload/preload-tab.js'),
        nodeIntegration: false,
        contextIsolation: true,
      }
    });

    registerContextMenu(view.webContents, {
      openInNewTab: (url) => this.openTabInBackground(url),
      openInNewTabAndSwitch: (url) => this.openTab(url, true),
    });

    view.webContents.setWindowOpenHandler(({ url, disposition }) => {
      if (disposition === 'foreground-tab') {
        this.openTab(url, true);  // Insert after current in open order
      } else {
        this.openTabInBackground(url);
      }
      return { action: 'deny' };
    });

    // Flag to identify the first did-navigate (from loadURL) vs subsequent user navigations
    let isInitialLoad = true;

    view.webContents.on('page-title-updated', (e, title) => {
      const t = this.tabs.get(id);
      if (t) {
        t.title = title;
        this.broadcastTabsUpdate();
        this.onStateChange();
        // Update history with improved title
        this.historyManager.addVisit(t.url, title);
      }
    });

    view.webContents.on('did-navigate', (e, url) => {
        const t = this.tabs.get(id);
        if (t) {
          t.url = url;

          // ── Update managed per-tab navigation history ──
          if (isInitialLoad) {
            isInitialLoad = false;
            // Initial loadURL: update current entry in-place if redirected
            if (t.navHistory.entries[t.navHistory.currentIndex] !== url) {
              t.navHistory.entries[t.navHistory.currentIndex] = url;
              console.log(`[TabManager] did-navigate (initial, redirect) ${id}: ${url}`);
            } else {
              console.log(`[TabManager] did-navigate (initial) ${id}: ${url}`);
            }
          } else if (this.managedNavTabs.has(id)) {
            this.managedNavTabs.delete(id);
            // Managed back/forward: update entry in-place if redirected
            if (t.navHistory.entries[t.navHistory.currentIndex] !== url) {
              t.navHistory.entries[t.navHistory.currentIndex] = url;
              console.log(`[TabManager] did-navigate (managed, redirect) ${id}: ${url}`);
            } else {
              console.log(`[TabManager] did-navigate (managed) ${id}: ${url} – index=${t.navHistory.currentIndex}`);
            }
          } else {
            // User-initiated navigation: truncate forward entries, push new URL
            const nh = t.navHistory;
            if (nh.entries[nh.currentIndex] !== url) {
              nh.entries.splice(nh.currentIndex + 1);
              nh.entries.push(url);
              nh.currentIndex = nh.entries.length - 1;
              console.log(`[TabManager] did-navigate (push) ${id}: ${url} – index=${nh.currentIndex}, total=${nh.entries.length}`);
            } else {
              console.log(`[TabManager] did-navigate (dedup) ${id}: ${url}`);
            }
          }

          this.broadcastTabsUpdate();
          this.onStateChange();
          // Record navigation in history
          this.historyManager.addVisit(url, t.title);
        }
    });

    view.webContents.on('did-navigate-in-page', (e, url, isMainFrame) => {
        const t = this.tabs.get(id);
        if (t) {
          t.url = url;

          // Track in-page navigations (pushState, hash changes) in main frame only
          if (isMainFrame && !this.managedNavTabs.has(id)) {
            const nh = t.navHistory;
            if (nh.entries[nh.currentIndex] !== url) {
              nh.entries.splice(nh.currentIndex + 1);
              nh.entries.push(url);
              nh.currentIndex = nh.entries.length - 1;
              console.log(`[TabManager] did-navigate-in-page (push) ${id}: ${url} – index=${nh.currentIndex}`);
            }
          }

          this.broadcastTabsUpdate();
          this.onStateChange();
          this.historyManager.addVisit(url, t.title);
        }
    });
    
    view.webContents.loadURL(tab.url);
    tab.view = view;

    this.mainWindow.contentView.addChildView(view);
    this.updateBounds();
  }

  /**
   * Open a new tab and switch to it.
   * @param afterCurrent If true, insert after the current tab in open order (for links).
   *                     If false, append to end (for Cmd+T / omnibar new-tab).
   */
  public openTab(url: string, afterCurrent: boolean = false) {
    const finalUrl = url.includes('://') ? url : `https://${url}`;
    const id = `tab-${this.tabCounter++}`;
    
    this.tabs.set(id, { id, url: finalUrl, title: 'Loading...', navHistory: { entries: [finalUrl], currentIndex: 0 } });
    
    // Add to open list
    if (afterCurrent && this.activeTabId) {
      const currentIdx = this.openOrder.indexOf(this.activeTabId);
      if (currentIdx !== -1) {
        this.openOrder.splice(currentIdx + 1, 0, id);
      } else {
        this.openOrder.push(id);
      }
    } else {
      this.openOrder.push(id);
    }
    
    // switchToTab handles adding to switchHistory
    this.switchToTab(id);
    this.broadcastTabsUpdate();
    this.onStateChange();
  }

  /**
   * Open a new tab in the background (don't switch to it).
   * Always inserts after the current tab in open order.
   * Inserts at position 1 in switch history (behind current).
   */
  public openTabInBackground(url: string) {
    const finalUrl = url.includes('://') ? url : `https://${url}`;
    const id = `tab-${this.tabCounter++}`;
    
    this.tabs.set(id, { id, url: finalUrl, title: 'Loading...', navHistory: { entries: [finalUrl], currentIndex: 0 } });
    
    // Add to open list right after current tab
    if (this.activeTabId) {
      const currentIdx = this.openOrder.indexOf(this.activeTabId);
      if (currentIdx !== -1) {
        this.openOrder.splice(currentIdx + 1, 0, id);
      } else {
        this.openOrder.push(id);
      }
    } else {
      this.openOrder.push(id);
    }
    
    // Add to switch history at position 1 (behind current, so closing
    // current tab will land on the most recently opened background tab)
    if (this.switchHistory.length > 0) {
      this.switchHistory.splice(1, 0, id);
    } else {
      this.switchHistory.push(id);
    }
    
    this.initTabView(id);

    // Keep the current active tab visible on top
    if (this.activeTabId) {
      const activeTab = this.tabs.get(this.activeTabId);
      if (activeTab?.view) {
        try {
          this.mainWindow.contentView.removeChildView(activeTab.view);
        } catch(e) {}
        this.mainWindow.contentView.addChildView(activeTab.view);
        activeTab.view.webContents.focus();
      }
    }

    this.broadcastTabsUpdate();
    this.onStateChange();
  }

  public navigateActiveTab(url: string) {
    if (!this.activeTabId) {
        this.openTab(url);
        return;
    }
    
    const activeTab = this.tabs.get(this.activeTabId);
    if (activeTab) {
        const finalUrl = url.includes('://') ? url : `https://${url}`;
        if (!activeTab.view) {
          activeTab.url = finalUrl;
          this.initTabView(this.activeTabId);
        } else {
          activeTab.view.webContents.loadURL(finalUrl);
        }
        this.hideUi();
        this.onStateChange();
    }
  }

  public reloadActiveTab(ignoreCache: boolean = false) {
    if (!this.activeTabId) return;
    const activeTab = this.tabs.get(this.activeTabId);
    if (activeTab?.view) {
      if (ignoreCache) {
        activeTab.view.webContents.reloadIgnoringCache();
      } else {
        activeTab.view.webContents.reload();
      }
    }
  }

  public goBack() {
    if (!this.activeTabId) return;
    const activeTab = this.tabs.get(this.activeTabId);
    if (!activeTab?.view) return;

    const nh = activeTab.navHistory;
    if (nh.currentIndex > 0) {
      nh.currentIndex--;
      this.managedNavTabs.add(this.activeTabId);
      console.log(`[TabManager] goBack ${this.activeTabId}: → index=${nh.currentIndex}, url=${nh.entries[nh.currentIndex]}`);
      activeTab.view.webContents.loadURL(nh.entries[nh.currentIndex]);
    } else {
      console.log(`[TabManager] goBack ${this.activeTabId}: SKIPPED – at index 0`);
    }
  }

  public goForward() {
    if (!this.activeTabId) return;
    const activeTab = this.tabs.get(this.activeTabId);
    if (!activeTab?.view) return;

    const nh = activeTab.navHistory;
    if (nh.currentIndex < nh.entries.length - 1) {
      nh.currentIndex++;
      this.managedNavTabs.add(this.activeTabId);
      console.log(`[TabManager] goForward ${this.activeTabId}: → index=${nh.currentIndex}, url=${nh.entries[nh.currentIndex]}`);
      activeTab.view.webContents.loadURL(nh.entries[nh.currentIndex]);
    } else {
      console.log(`[TabManager] goForward ${this.activeTabId}: SKIPPED – at last index`);
    }
  }

  public switchToTab(id: string) {
    if (!this.tabs.has(id)) return;

    // Already on this tab and view is live — just close the UI
    if (id === this.activeTabId && this.tabs.get(id)?.view) {
      this.hideUi();
      return;
    }
    
    const targetTab = this.tabs.get(id)!;
    
    if (!targetTab.view) {
      this.initTabView(id);
    }

    this.activeTabId = id;

    // Update switch history: move to front (MRU)
    this.switchHistory = [id, ...this.switchHistory.filter(tid => tid !== id)];

    // Push Target Tab to top of stack
    try {
        this.mainWindow.contentView.removeChildView(targetTab.view!);
    } catch(e) {}
    this.mainWindow.contentView.addChildView(targetTab.view!);
    
    // Ensure bounds are correct after re-adding
    const bounds = this.mainWindow.getContentBounds();
    targetTab.view!.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
    
    // Focus it
    targetTab.view!.webContents.focus();
    
    // Hide UI now that we switched
    this.hideUi();
    this.onStateChange();
  }

  public closeCurrentTab() {
     if (!this.activeTabId) return;
     
     const closingId = this.activeTabId;
     const currentTab = this.tabs.get(closingId);
     if (currentTab) {
         if (currentTab.view) {
             try {
                 this.mainWindow.contentView.removeChildView(currentTab.view);
             } catch(e) {}
             /* @ts-ignore */
             currentTab.view.webContents.destroy?.(); 
         }
         this.tabs.delete(closingId);
     }

     // Remove from both lists
     this.openOrder = this.openOrder.filter(id => id !== closingId);
     this.switchHistory = this.switchHistory.filter(id => id !== closingId);
     this.activeTabId = null;
     
     // Switch to previous tab in MRU history
     if (this.switchHistory.length > 0) {
         this.switchToTab(this.switchHistory[0]);
     } else {
         this.broadcastTabsUpdate();
         this.setUiMode('home');
     }
     this.onStateChange();
  }

  public showOmnibar(intent: 'new-tab' | 'current-tab' = 'new-tab') {
      this.setUiMode('omnibar', intent);
  }

  public showTabSwitcher(intent: string = 'search') {
      if (this.tabs.size === 0) return;
      // 'search' (Cmd+E) shows tabs in open order; 'navigate' (Ctrl+Tab) shows MRU order
      this.broadcastTabsUpdate(intent === 'search' ? 'open' : 'mru');
      this.setUiMode('tab-switcher', intent);
  }

  public handleTabNavigate(direction: 'next' | 'prev') {
      if (this.currentMode === 'tab-switcher') {
          this.uiView.webContents.send('tab-switcher-action', direction);
      } else {
          this.showTabSwitcher('navigate');
      }
  }
  
  public showHistory() {
      this.setUiMode('history');
  }

  public hideUi() {
      if (this.tabs.size === 0) {
          this.setUiMode('home');
          return;
      }
      this.setUiMode('hidden');
      if (this.activeTabId) {
          this.tabs.get(this.activeTabId)?.view?.webContents.focus();
      } else {
          this.mainWindow.focus();
      }
  }

  private setUiMode(mode: 'hidden' | 'omnibar' | 'tab-switcher' | 'home' | 'history', intent?: string) {
      if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
      
      this.currentMode = mode;
      
      let payload: any = undefined;
      if (mode === 'omnibar') {
          payload = { intent };
          if (intent === 'current-tab' && this.activeTabId) {
              const activeTab = this.tabs.get(this.activeTabId);
              if (activeTab) {
                  payload.url = activeTab.url;
              }
          }
      } else if (mode === 'tab-switcher') {
          payload = { intent };
      }

      this.uiView.webContents.send('update-ui-mode', mode, payload);
      
      try {
          this.mainWindow.contentView.removeChildView(this.uiView);
      } catch(e) {}

      if (mode !== 'hidden') {
          this.mainWindow.contentView.addChildView(this.uiView);
          const bounds = this.mainWindow.getContentBounds();
          this.uiView.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
          this.mainWindow.setIgnoreMouseEvents(false);
          this.uiView.webContents.focus();
      } else {
          if (this.tabs.size === 0) {
              this.mainWindow.setIgnoreMouseEvents(true, { forward: true });
          } else {
              this.mainWindow.setIgnoreMouseEvents(false);
          }
      }
  }

  public broadcastTabsUpdate(order: 'mru' | 'open' = 'mru') {
      const ids = order === 'open' ? this.openOrder : this.switchHistory;
      const simplifiedTabs = ids
          .filter(id => this.tabs.has(id))
          .map(id => {
              const t = this.tabs.get(id)!;
              return { id: t.id, title: t.title, url: t.url };
          });
      this.uiView.webContents.send('update-tabs', simplifiedTabs);
  }

  public getTabsCount() {
    return this.tabs.size;
  }

  /** Returns true if the given webContents ID belongs to one of this manager's tab views. */
  public hasTabWebContents(webContentsId: number): boolean {
    for (const tab of this.tabs.values()) {
      if (tab.view?.webContents.id === webContentsId) return true;
    }
    return false;
  }

  /** Navigate back for the tab identified by its webContents ID. Returns true if navigation was triggered. */
  public goBackByWebContentsId(wcId: number): boolean {
    for (const [id, tab] of this.tabs.entries()) {
      if (tab.view?.webContents.id === wcId) {
        const nh = tab.navHistory;
        if (nh.currentIndex > 0) {
          nh.currentIndex--;
          this.managedNavTabs.add(id);
          console.log(`[TabManager] goBack (gesture) ${id}: → index=${nh.currentIndex}, url=${nh.entries[nh.currentIndex]}`);
          tab.view.webContents.loadURL(nh.entries[nh.currentIndex]);
          return true;
        }
        console.log(`[TabManager] goBack (gesture) ${id}: SKIPPED – at index 0, entries=${nh.entries.length}`);
        return false;
      }
    }
    return false;
  }

  /** Navigate forward for the tab identified by its webContents ID. Returns true if navigation was triggered. */
  public goForwardByWebContentsId(wcId: number): boolean {
    for (const [id, tab] of this.tabs.entries()) {
      if (tab.view?.webContents.id === wcId) {
        const nh = tab.navHistory;
        if (nh.currentIndex < nh.entries.length - 1) {
          nh.currentIndex++;
          this.managedNavTabs.add(id);
          console.log(`[TabManager] goForward (gesture) ${id}: → index=${nh.currentIndex}, url=${nh.entries[nh.currentIndex]}`);
          tab.view.webContents.loadURL(nh.entries[nh.currentIndex]);
          return true;
        }
        console.log(`[TabManager] goForward (gesture) ${id}: SKIPPED – at last index, entries=${nh.entries.length}`);
        return false;
      }
    }
    return false;
  }

  /** Check whether the tab identified by its webContents ID can go back / forward. */
  public canNavigateByWebContentsId(wcId: number): { canGoBack: boolean; canGoForward: boolean } {
    for (const tab of this.tabs.values()) {
      if (tab.view?.webContents.id === wcId) {
        const nh = tab.navHistory;
        return { canGoBack: nh.currentIndex > 0, canGoForward: nh.currentIndex < nh.entries.length - 1 };
      }
    }
    return { canGoBack: false, canGoForward: false };
  }

  /** Send a message to the UI view of this window. */
  public sendToUi(channel: string, ...args: any[]) {
    if (!this.mainWindow.isDestroyed()) {
      this.uiView.webContents.send(channel, ...args);
    }
  }

  public showHome() {
    this.setUiMode('home');
  }

  public getState(): TabManagerState {
    return {
      tabs: Array.from(this.tabs.values()).map(t => ({
        id: t.id,
        url: t.url,
        title: t.title,
        navHistory: { entries: [...t.navHistory.entries], currentIndex: t.navHistory.currentIndex },
      })),
      openOrder: [...this.openOrder],
      switchHistory: [...this.switchHistory],
      activeTabId: this.activeTabId
    };
  }
}
