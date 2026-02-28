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

  constructor(mainWindow: BrowserWindow, uiView: WebContentsView) {
    this.mainWindow = mainWindow;
    this.uiView = uiView;

    // Listen for tab events from UI
    ipcMain.on('open-url', (_, url) => this.openTab(url));
    ipcMain.on('switch-tab', (_, tabId) => this.switchToTab(tabId));
    ipcMain.on('close-current-tab', () => this.closeCurrentTab());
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
    
    // Ensure the new view takes up the whole background
    const updateBounds = () => {
        const bounds = this.mainWindow.getBounds();
        view.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
    };
    updateBounds();
    this.mainWindow.on('resize', updateBounds); // Simplified, ideally manage this centrally

    this.switchToTab(id);
    this.broadcastTabsUpdate();
  }

  public switchToTab(id: string) {
    if (!this.tabs.has(id)) return;
    
    this.activeTabId = id;

    // Bring the selected tab to the front of all OTHER tabs
    // Note: We don't change z-index directly in modern WebContentsView easily, 
    // the standard way is to remove and re-add to push it to the top of the stack.
    // However, our UI view MUST always be on top of EVERYTHING.

    const targetTab = this.tabs.get(id)!;
    
    // 1. Remove UI
    this.mainWindow.contentView.removeChildView(this.uiView);
    
    // 2. Remove Target Tab and Re-add it to push to top of tab stack
    this.mainWindow.contentView.removeChildView(targetTab.view);
    this.mainWindow.contentView.addChildView(targetTab.view);
    
    // 3. Re-add UI on top of everything
    this.mainWindow.contentView.addChildView(this.uiView);

    // Focus it
    targetTab.view.webContents.focus();
    
    // Hide UI now that we switched
    this.hideUi();
  }

  public closeCurrentTab() {
     if (!this.activeTabId) return;
     
     const currentTab = this.tabs.get(this.activeTabId);
     if (currentTab) {
         this.mainWindow.contentView.removeChildView(currentTab.view);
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
     }
  }

  // --- UI Control Helpers ---

  public showOmnibar() {
      console.log('[TabManager] showOmnibar invoked');
      this.setUiMode('omnibar');
  }

  public showTabSwitcher() {
      console.log(`[TabManager] showTabSwitcher invoked, tabs count: ${this.tabs.size}`);
      if (this.tabs.size === 0) return; // Don't show if empty
      this.setUiMode('tab-switcher');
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

  private setUiMode(mode: 'hidden' | 'omnibar' | 'tab-switcher') {
      console.log(`[TabManager] setUiMode: ${mode}`);
      // Send IPC to SolidJS to show the correct component
      this.uiView.webContents.send('update-ui-mode', mode);
      
      if (mode !== 'hidden') {
          // Ensure UI view is on top and focused
          this.mainWindow.contentView.removeChildView(this.uiView);
          this.mainWindow.contentView.addChildView(this.uiView);
          this.uiView.webContents.focus();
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
