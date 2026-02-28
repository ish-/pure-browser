import { app, WebContentsView, BrowserWindow, ipcMain } from 'electron';
import { registerContextMenu } from './contextMenu';
import { HistoryManager } from './HistoryManager';

export interface TabData {
  id: string;
  url: string;
  title: string;
  view?: WebContentsView;
}

export interface TabManagerState {
  tabs: Array<{ id: string; url: string; title: string }>;
  activeTabId: string | null;
}

export class TabManager {
  private tabs: Map<string, TabData> = new Map();
  private activeTabId: string | null = null;
  private mainWindow: BrowserWindow;
  private uiView: WebContentsView;
  private tabCounter = 0;
  public currentMode: 'hidden' | 'omnibar' | 'tab-switcher' | 'home' | 'history' = 'hidden';
  private onStateChange: () => void;
  private historyManager: HistoryManager;

  constructor(mainWindow: BrowserWindow, uiView: WebContentsView, onStateChange: () => void, historyManager: HistoryManager, initialState?: TabManagerState) {
    this.mainWindow = mainWindow;
    this.uiView = uiView;
    this.onStateChange = onStateChange;
    this.historyManager = historyManager;

    if (initialState && initialState.tabs.length > 0) {
      initialState.tabs.forEach(tab => {
        this.tabs.set(tab.id, { ...tab });
        const numericId = parseInt(tab.id.replace('tab-', ''));
        if (!isNaN(numericId) && numericId >= this.tabCounter) {
          this.tabCounter = numericId + 1;
        }
      });
      this.activeTabId = initialState.activeTabId;
      // We'll let the main process or initial switch handle the first tab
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
        nodeIntegration: false,
        contextIsolation: true,
      }
    });

    registerContextMenu(view.webContents);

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
          this.broadcastTabsUpdate();
          this.onStateChange();
          // Record navigation in history
          this.historyManager.addVisit(url, t.title);
        }
    });

    view.webContents.on('did-navigate-in-page', (e, url) => {
        const t = this.tabs.get(id);
        if (t) {
          t.url = url;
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

  public openTab(url: string) {
    const finalUrl = url.includes('://') ? url : `https://${url}`;
    const id = `tab-${this.tabCounter++}`;
    
    this.tabs.set(id, { id, url: finalUrl, title: 'Loading...' });
    
    this.switchToTab(id);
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

  public switchToTab(id: string) {
    if (!this.tabs.has(id)) return;
    
    const targetTab = this.tabs.get(id)!;
    
    if (!targetTab.view) {
      this.initTabView(id);
    }

    this.activeTabId = id;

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
     
     const currentTab = this.tabs.get(this.activeTabId);
     if (currentTab) {
         if (currentTab.view) {
             try {
                 this.mainWindow.contentView.removeChildView(currentTab.view);
             } catch(e) {}
             /* @ts-ignore */
             currentTab.view.webContents.destroy?.(); 
         }
         this.tabs.delete(this.activeTabId);
     }

     this.activeTabId = null;
     
     if (this.tabs.size > 0) {
         const firstAvailable = Array.from(this.tabs.keys())[0];
         this.switchToTab(firstAvailable);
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
      this.broadcastTabsUpdate();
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

  public broadcastTabsUpdate() {
      const activeId = this.activeTabId;
      const simplifiedTabs = Array.from(this.tabs.values())
          .map(t => ({
              id: t.id,
              title: t.title,
              url: t.url
          }))
          .sort((a, b) => {
              if (a.id === activeId) return -1;
              if (b.id === activeId) return 1;
              return 0;
          });
      this.uiView.webContents.send('update-tabs', simplifiedTabs);
  }

  public getTabsCount() {
    return this.tabs.size;
  }

  public showHome() {
    this.setUiMode('home');
  }

  public getState(): TabManagerState {
    return {
      tabs: Array.from(this.tabs.values()).map(t => ({ id: t.id, url: t.url, title: t.title })),
      activeTabId: this.activeTabId
    };
  }
}
