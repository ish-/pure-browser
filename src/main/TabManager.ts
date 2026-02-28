import { app, WebContentsView, BrowserWindow, ipcMain } from 'electron';

export interface TabData {
  id: string;
  url: string;
  title: string;
  view: WebContentsView;
}

export class TabManager {
  private tabs: Map<string, TabData> = new Map();
  private activeTabId: string | null = null;
  private mainWindow: BrowserWindow;
  private uiView: WebContentsView;
  private tabCounter = 0;
  public currentMode: 'hidden' | 'omnibar' | 'tab-switcher' = 'hidden';

  constructor(mainWindow: BrowserWindow, uiView: WebContentsView) {
    this.mainWindow = mainWindow;
    this.uiView = uiView;

    // Listen for tab events from UI
    ipcMain.on('open-url', (_, url) => this.openTab(url));
    ipcMain.on('switch-tab', (_, tabId) => this.switchToTab(tabId));
    ipcMain.on('close-current-tab', () => this.closeCurrentTab());
    ipcMain.on('hide-ui', () => this.hideUi());
    ipcMain.on('navigate-active-tab', (_, url) => this.navigateActiveTab(url));
    
    // Centralize resize logic here
    this.mainWindow.on('resize', () => {
      this.updateBounds();
    });
  }

  private updateBounds() {
      const bounds = this.mainWindow.getContentBounds();
      // bounds: x and y in getContentBounds are screen coordinates, but setBounds uses coordinates relative to the view's container.
      const localBounds = { x: 0, y: 0, width: bounds.width, height: bounds.height };
      
      this.uiView.setBounds(localBounds);
      
      for (const tab of this.tabs.values()) {
          tab.view.setBounds(localBounds);
      }
  }

  public openTab(url: string) {
    // Basic fix for missing protocol
    const finalUrl = url.includes('://') ? url : `https://${url}`;
    
    const id = `tab-${this.tabCounter++}`;
    
    const view = new WebContentsView({
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        // sandbox: true // Enable for production
      }
    });

    view.webContents.on('page-title-updated', (e, title) => {
      const tab = this.tabs.get(id);
      if (tab) {
        tab.title = title;
        this.broadcastTabsUpdate();
      }
    });

    view.webContents.on('did-navigate', (e, url) => {
        const tab = this.tabs.get(id);
        if (tab) {
          tab.url = url;
          this.broadcastTabsUpdate();
        }
    });
    
    view.webContents.loadURL(finalUrl);

    this.tabs.set(id, { id, url: finalUrl, title: 'Loading...', view });
    
    this.mainWindow.contentView.addChildView(view);
    this.updateBounds();

    this.switchToTab(id);
    this.broadcastTabsUpdate();
  }

  public navigateActiveTab(url: string) {
    if (!this.activeTabId) {
        // If no active tab exists, just open a new one
        this.openTab(url);
        return;
    }
    
    const activeTab = this.tabs.get(this.activeTabId);
    if (activeTab) {
        const finalUrl = url.includes('://') ? url : `https://${url}`;
        activeTab.view.webContents.loadURL(finalUrl);
        // Hide UI immediately
        this.hideUi();
    }
  }

  public switchToTab(id: string) {
    if (!this.tabs.has(id)) return;
    
    this.activeTabId = id;

    const targetTab = this.tabs.get(id)!;
    
    // Push Target Tab to top of stack
    try {
        this.mainWindow.contentView.removeChildView(targetTab.view);
    } catch(e) {}
    this.mainWindow.contentView.addChildView(targetTab.view);
    
    // Ensure bounds are correct after re-adding
    const bounds = this.mainWindow.getContentBounds();
    targetTab.view.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
    
    // Focus it
    targetTab.view.webContents.focus();
    
    // Hide UI now that we switched
    this.hideUi();
  }

  public closeCurrentTab() {
     if (!this.activeTabId) return;
     
     const currentTab = this.tabs.get(this.activeTabId);
     if (currentTab) {
         try {
             this.mainWindow.contentView.removeChildView(currentTab.view);
         } catch(e) {}
         /* @ts-ignore - explicitly destroy webcontents to free memory */
         currentTab.view.webContents.destroy?.(); 
         this.tabs.delete(this.activeTabId);
     }

     this.activeTabId = null;
     
     // Fallback to another tab if available
     if (this.tabs.size > 0) {
         const firstAvailable = Array.from(this.tabs.keys())[0];
         this.switchToTab(firstAvailable);
     } else {
         this.broadcastTabsUpdate();
         this.hideUi();
     }
  }

  // --- UI Control Helpers ---

  public showOmnibar(intent: 'new-tab' | 'current-tab' = 'new-tab') {
      console.log(`[TabManager] showOmnibar invoked with intent: ${intent}`);
      this.setUiMode('omnibar', intent);
  }

  public showTabSwitcher() {
      console.log(`[TabManager] showTabSwitcher invoked, tabs count: ${this.tabs.size}`);
      if (this.tabs.size === 0) return; // Don't show if empty
      this.broadcastTabsUpdate();
      this.setUiMode('tab-switcher');
  }

  public handleTabNavigate(direction: 'next' | 'prev') {
      if (this.currentMode === 'tab-switcher') {
          this.uiView.webContents.send('tab-switcher-action', direction);
      } else {
          this.showTabSwitcher();
          // Send 'next' immediately so first cmd+tab selects the second item (previous tab)
          // Actually, since selectedIndex defaults to 0, let's just let it be 0.
      }
  }
  
  public hideUi() {
      console.log('[TabManager] hideUi invoked');
      this.setUiMode('hidden');
      if (this.activeTabId) {
          this.tabs.get(this.activeTabId)?.view.webContents.focus();
      } else {
          this.mainWindow.focus();
      }
  }

  private setUiMode(mode: 'hidden' | 'omnibar' | 'tab-switcher', intent?: string) {
      console.log(`[TabManager] setUiMode: ${mode}`);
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
      }
      
      // Send IPC to SolidJS to show the correct component
      this.uiView.webContents.send('update-ui-mode', mode, payload);
      
      try {
          this.mainWindow.contentView.removeChildView(this.uiView);
      } catch(e) {}

      if (mode !== 'hidden') {
          // Ensure UI view is on top and focused
          this.mainWindow.contentView.addChildView(this.uiView);
          
          // Re-apply bounds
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

  private broadcastTabsUpdate() {
      const simplifiedTabs = Array.from(this.tabs.values()).map(t => ({
          id: t.id,
          title: t.title,
          url: t.url
      }));
      this.uiView.webContents.send('update-tabs', simplifiedTabs);
  }
}
