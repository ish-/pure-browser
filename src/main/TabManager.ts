import { app, View, WebContentsView, BrowserWindow, clipboard } from 'electron';
import * as path from 'path';
import { registerContextMenu } from './contextMenu';
import { HistoryManager } from './HistoryManager';
import { trackTab, markActiveTab, moveTrackedTab } from './extensions';
import { onTitleBarFocus, setTitleBarInfo, titleBarContents, titleBarInset, TitleBarAction } from './windowControls';
import { pageColor } from './pageColor';
import { pageBounds, pageRadius } from './pageBorder';
import { findInPage, findStep, clearFind, prepareFindClick, sendClick, EMPTY_FIND_RESULT, FindOptions, FindResult } from './findInPage';
import { listOutline, previewOutline, commitOutline, cancelOutline, EMPTY_OUTLINE, OutlineResult } from './pageOutline';
import { agentTabState, AgentTab, AgentTabState, shareOpenedTab } from './agentAccess';
import { loadFavicon } from './favicon';
import { fadeOutAndClose } from './tabCloseFade';
import { dimPage, undimPage, dimWhileNavigating, PageLoadDim } from './pageLoadDim';
import { watchLoadErrors, showsLoadError } from './loadErrors';
import { isCrash, askAboutCrash, askAboutHang, exitHungPage } from './tabCrash';
import { watchBeforeUnload, markReload } from './beforeUnload';
import { queueAuthRequest, nextAuthRequest, answerAuth, cancelAuth } from './httpAuth';
import type { TaskPages } from './tasks';
import type { SpaceInfo } from './spaces';
import { watchTabForLifecycle, pageOnScreen, LifecycleCandidate } from './tabLifecycle';
import { archiveTab as storeArchivedTab, ArchivedTab } from './tabArchive';
import { newTabId, noteTabIds } from './tabIds';
import { pushClosed, popClosed, reopenClosedWindow, reopenClosedSpace } from './closedTabs';
import { keepPageFocused } from './tabKeepAwake';
import { prepareToast, showToast, toastContents } from './toast';
import { watchLinkHint, refreshLinkHint, linkHintContents } from './linkHint';
import type { FilesAndLinks } from './localFiles';
import { addressText, fileKind, titleIsFileName, withScheme } from '../shared/address';
import { originLabel, settingsOrigin, siteSettingsOriginOf, siteSettingsUrl } from '../shared/siteSettings';

/** The scheme prefix used for internal browser pages. Change this constant to rename the protocol. */
export const BROWSER_SCHEME = 'browser';

/** A browser:// page's tab title: "Settings", "Home"; "Site Settings · example.com". */
function internalPageTitle(url: string): string {
  const site = siteSettingsOriginOf(url);
  if (site) return `Site Settings · ${originLabel(site)}`;
  const page = url.replace(`${BROWSER_SCHEME}://`, '');
  return page.charAt(0).toUpperCase() + page.slice(1);
}

function originOf(url: string): string {
  try { return new URL(url).origin; } catch { return url; }
}

export interface TabData {
  id: string;
  url: string;
  title: string;
  view?: WebContentsView;
  /**
   * Mirror of Chromium's history of the tab (webContents.navigationHistory), refreshed on every
   * navigation by syncNavHistory; for a tab whose view is not created yet, the history it will be
   * restored with. Read by the timeline, the title bar and the session.
   */
  navHistory: { entries: string[]; currentIndex: number };
  /** Entries with page state (scroll, forms) saved in the session, for a tab not loaded since. */
  savedEntries?: Electron.NavigationEntry[];
  /**
   * Tab whose page opened this one: a link to a new tab, window.open, the context menu. Back with
   * nothing to go back to closes this tab and returns there (backClosesTab). Saved in the session.
   */
  openerId?: string;
  /** Muted from the tab switcher. Kept here so a tab whose view is not created yet can be muted too. Not saved in the session. */
  muted?: boolean;
  /** The page's icon as a small data URL (favicon.ts). Saved in the session, so a tab not loaded since shows it too. */
  favicon?: string;
  /**
   * The webContents Chromium already created for this tab's page (window.open, a link to a new
   * tab): initTabView shows it instead of loading `url`, which keeps `window.opener`. Cleared there.
   */
  adopt?: Electron.WebContents;
  /** Referrer and form data for the first load of `url` (a link opened in the background). Cleared in initTabView. */
  load?: Electron.LoadURLOptions;
  /**
   * When it was last on screen: set when its view is hidden (syncTabVisibility), none while it
   * shows. Saved in the session, so tabLifecycle.ts counts toward freezing, sleep and the archive
   * across restarts.
   */
  lastSeenAt?: number;
  /**
   * Pinned, as in Arc: first in openOrder (the switcher's Pinned section), never archived, and
   * closing it (Cmd+W, the switcher's ×) takes it back to this page, unloaded, instead of removing
   * it (closePinnedTab). Saved in the session.
   */
  pinned?: PinnedPage;
  /**
   * Kept awake: it runs as the tab in front does, its view visible (syncTabVisibility) and its page
   * focused (tabKeepAwake.ts), and it is never frozen, put to sleep or archived. Saved in the session.
   */
  keepAwake?: boolean;
}

/** The page a tab was pinned at, which closing it goes back to. */
export interface PinnedPage {
  url: string;
  title: string;
  favicon?: string;
}

/** What the tab switcher gets for each tab (`update-tabs`). */
export interface TabInfo {
  id: string;
  title: string;
  url: string;
  audible: boolean;
  muted: boolean;
  /** Shared with agents (agentAccess.ts): 'on', or 'paused' on a site not allowed in it. */
  agent?: AgentTabState;
  /** Data URL of the page's icon; none for internal pages and pages without one. */
  favicon?: string;
  /** Its page is not loaded: put to sleep (tabLifecycle.ts), or restored and not opened since. Loads when switched to. */
  asleep?: boolean;
  /** Pinned (TabData.pinned): listed first, in open order. */
  pinned?: boolean;
  /** Kept awake (TabData.keepAwake). */
  keepAwake?: boolean;
  /** The window's active tab: Cmd+P opens with it selected. */
  active?: boolean;
  /** Its hotkey, ⌘1 – ⌘9 (selectTabByNumber): 1 – 8 for the first eight tabs in open order, 9 for the last. */
  number?: number;
}

export interface TabManagerState {
  tabs: Array<{ id: string; url: string; title: string; navHistory?: { entries: string[]; currentIndex: number }; navEntries?: Electron.NavigationEntry[]; openerId?: string; favicon?: string; lastSeenAt?: number; pinned?: PinnedPage; keepAwake?: boolean }>;
  openOrder: string[];
  switchHistory: string[];
  activeTabId: string | null;
}

export type UiMode = 'hidden' | 'omnibar' | 'tab-switcher' | 'history' | 'extensions' | 'find' | 'auth' | 'tasks';

/** Where the omnibar opens what is typed: ⌘T or ⌘L. */
type OmnibarIntent = 'new-tab' | 'current-tab';

/** A place the user was at: a tab and an entry of its navHistory (see moveInTimeline). */
interface TimelineLocation {
  tabId: string;
  index: number;
  url: string;
}

const TIMELINE_MAX = 100;

const isDev = process.env.NODE_ENV !== 'production';

/** The tab set each window shows (attachTo, detach). */
const windowSpace = new WeakMap<BrowserWindow, TabManager>();
/** Windows whose own events are wired (TabManager.wireWindow), once each. */
const wiredWindows = new WeakSet<BrowserWindow>();
/** Tab sets detached from a window that still holds their tabs running as if in front (TabManager.parkedIn). */
const parkedSpaces = new WeakMap<BrowserWindow, Set<TabManager>>();

/** The manager each tab's page belongs to (initTabView, moveTabTo). */
const tabOwners = new WeakMap<Electron.WebContents, TabManager>();

/** The tab set a tab's page belongs to, whether a window shows it or not. */
export function tabOwner(wc: Electron.WebContents): TabManager | undefined {
  return tabOwners.get(wc);
}

/**
 * A new tab that has not painted by then comes to the front anyway, loading or not (see
 * TabManager.pendingShow). One whose load fails or stops comes at once.
 */
const NEW_TAB_MAX_WAIT_MS = 5000;

/**
 * A hidden tab switched to waits under the tab in front until its page draws a frame (preload's
 * 'tab:frame'), but no longer than this (see TabManager.pendingShow).
 */
const HIDDEN_TAB_MAX_WAIT_MS = 250;
/** How far pinch zoom magnifies a page (Chrome's limit on macOS, as remembered; not checked). */
const PINCH_ZOOM_MAX = 3;
/** When a new window makes its view for notices (toast.ts). */
const TOAST_PREPARE_DELAY_MS = 2000;
/** Links opened in background tabs this close together count up in one notice (shown 2.8 s after the last, toast.ts). */
const BACKGROUND_TOAST_COUNT_MS = 2500;
/** How long a local file's tab may take to show its page or turn into a download (TabManager.openFilesAndLinks). */
const LOCAL_FILE_MAX_WAIT_MS = 10_000;

/** A number setting, clamped to its range; `def` when unset or not a number. */
function numberSetting(v: unknown, min: number, max: number, def: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def;
}

export class TabManager {
  private tabs: Map<string, TabData> = new Map();
  private openOrder: string[] = [];       // Visual/creation order
  private switchHistory: string[] = [];   // MRU order (index 0 = most recent)
  private activeTabId: string | null = null;
  /**
   * The window that shows this tab set, and its overlay; null while no window shows it (detach).
   * Code that needs them returns early without them: a hidden tab set touches no window.
   */
  private mainWindow: BrowserWindow | null;
  private uiView: WebContentsView | null;
  /**
   * While detached: the window it was detached from, which keeps its tabs kept awake or shared
   * with an agent, visible under every other view, so that they run as in front (runsInFront).
   */
  private parkedIn: BrowserWindow | null = null;
  public currentMode: UiMode = 'hidden';
  /** Where the omnibar last shown opens what is typed (showOmnibar). */
  private omnibarIntent: OmnibarIntent = 'new-tab';
  private onStateChange: () => void;
  private historyManager: HistoryManager;
  private getSettings: () => Record<string, any>;
  /** Tab whose page holds the current find session's highlights. */
  private findTarget: Electron.WebContents | null = null;
  /** Order of the last list sent to the switcher, so updates while it is open keep that order. */
  private tabsOrder: 'mru' | 'open' = 'mru';
  /** Tab whose page has an open Go to Heading session (it scrolls back if the list closes unused). */
  private outlineTarget: Electron.WebContents | null = null;
  /**
   * Back/forward across tabs, like VS Code's Go Back / Go Forward: each place the active
   * tab arrived at, by navigating or by being switched to, in order. Per window, not saved.
   */
  private timeline: TimelineLocation[] = [];
  private timelinePos = -1;
  /** True while a timeline move switches tabs, so the move is not recorded as a new place. */
  private movingInTimeline = false;
  /** Tab pages that have painted content (preload-tab's first-contentful-paint) or finished loading. */
  private painted = new WeakSet<Electron.WebContents>();
  /**
   * A tab switched to that has nothing to show yet. It is already the active tab, but its view waits
   * under the tab that was in front (`coverId`). A new page that has not painted waits, with the
   * tab in front dimmed (pageLoadDim.ts), until it paints or NEW_TAB_MAX_WAIT_MS passes; a page
   * that was hidden (syncTabVisibility), undimmed, until it draws a frame or HIDDEN_TAB_MAX_WAIT_MS
   * passes, as a page loaded in the background has drawn nothing yet. The page of `coverId` is out
   * of focus, so `shield`, an empty view right above it, takes the mouse from it (shieldOver).
   */
  private pendingShow: { tabId: string; coverId: string; dimmed: boolean; shield: View; timer: ReturnType<typeof setTimeout> } | null = null;
  /** Calls waiting for a page's next frame (whenFramed). */
  private frameWaiters = new Map<Electron.WebContents, Array<() => void>>();
  /** The page blurred behind the open overlay (syncOverlayBlur). */
  private overlayBlurred: Electron.WebContents | null = null;
  /** The page whose sign-in prompt the overlay shows (UiMode 'auth', httpAuth.ts). */
  private authTarget: Electron.WebContents | null = null;
  /** Set on the window's 'close': its tabs' pages are destroyed with it, not closed one by one. */
  private windowClosing = false;
  /** Links opened in background tabs lately, for toastOpenedInBackground's count. */
  private openedInBackground: { count: number; at: number } | null = null;

  /** The space this tab set is (spaces.ts): its id, and the name and icon the user gave it. */
  public readonly space: SpaceInfo;

  /** A tab set no window shows yet: attachTo shows it. */
  constructor(space: SpaceInfo, onStateChange: () => void, historyManager: HistoryManager, getSettings: () => Record<string, any>, initialState?: TabManagerState) {
    this.space = space;
    this.mainWindow = null;
    this.uiView = null;
    this.onStateChange = onStateChange;
    this.historyManager = historyManager;
    this.getSettings = getSettings;

    if (initialState && initialState.tabs.length > 0) {
      initialState.tabs.forEach(({ navHistory, navEntries, ...tab }) => {
        const entries = navHistory?.entries.length ? navHistory.entries : [tab.url];
        const currentIndex = Math.min(Math.max(navHistory?.currentIndex ?? 0, 0), entries.length - 1);
        this.tabs.set(tab.id, { ...tab, navHistory: { entries, currentIndex }, savedEntries: navEntries, lastSeenAt: tab.lastSeenAt ?? Date.now() });
      });
      noteTabIds(this.tabs.keys());
      this.activeTabId = initialState.activeTabId;

      // Restore open order (visual order)
      if (initialState.openOrder && initialState.openOrder.length > 0) {
        this.openOrder = initialState.openOrder.filter(id => this.tabs.has(id));
      } else {
        this.openOrder = initialState.tabs.map(t => t.id);
      }
      this.sortPinnedFirst();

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
  }

  /** The window that shows this tab set now; null while it is detached. */
  private bindWindow(win: BrowserWindow, uiView: WebContentsView) {
    TabManager.wireWindow(win);
    this.mainWindow = win;
    this.uiView = uiView;
    this.windowClosing = false;
    this.sentPageFrame = '';
    windowSpace.set(win, this);
  }

  /** Whether a window shows this tab set. */
  public isAttached(): boolean {
    return !!this.mainWindow && !this.mainWindow.isDestroyed();
  }

  /** The window that shows this tab set, if one does. */
  public window(): BrowserWindow | null {
    return this.isAttached() ? this.mainWindow : null;
  }

  /**
   * Show this tab set in `win`, with that window's overlay `uiView`, after the window's own was
   * detached: its tab views go into the window, the active tab in front, and extensions place its
   * tabs in that window (moveTrackedTab). With `keepSwitcher`, a tab switcher open in the window
   * stays open for this tab set (showSpace in main.ts, then showTabSwitcher).
   */
  public attachTo(win: BrowserWindow, uiView: WebContentsView, keepSwitcher = false) {
    if (this.mainWindow) this.detach();
    // Its views parked in a window move into this one below.
    this.leaveParking();
    const shown = windowSpace.get(win);
    keepSwitcher = keepSwitcher && shown?.currentMode === 'tab-switcher';
    if (shown && shown !== this) shown.detach(keepSwitcher);
    this.bindWindow(win, uiView);
    if (keepSwitcher) this.currentMode = 'tab-switcher';
    const content = win.contentView;
    const front = this.activeTabId ? this.tabs.get(this.activeTabId)?.view : undefined;
    for (const id of this.openOrder) {
      const view = this.tabs.get(id)?.view;
      const wc = view?.webContents;
      if (!view || !wc || wc.isDestroyed()) continue;
      if (view !== front) content.addChildView(view, 0);
      // A page made while no window showed the tab set is not tracked yet (initTabView).
      trackTab(wc, win);
      moveTrackedTab(wc, win);
    }
    if (front?.webContents && !front.webContents.isDestroyed()) {
      if (content.children.includes(uiView)) this.placeUnder(front, uiView);
      else content.addChildView(front);
      markActiveTab(front.webContents);
    }
    this.updateBounds();
    this.syncTabVisibility();
    this.updateTitleBar();
    this.broadcastTabsUpdate();
    this.onStateChange();
  }

  /**
   * Take this tab set out of its window, which shows none until another is attached (attachTo).
   * The overlay closes, and the tabs' pages go on running, hidden; extensions keep them in that
   * window. While detached the tab set touches no window: code that needs one returns early.
   * Tabs kept awake or shared with an agent stay in the window, visible under every other view
   * (parkedIn), unless the window is closing. With `keepOverlay`, an open tab switcher is left on
   * screen for the next tab set (attachTo).
   */
  public detach(keepOverlay = false) {
    const win = this.mainWindow;
    if (!win) return;
    const park = !win.isDestroyed() && !this.windowClosing;
    if (keepOverlay && this.currentMode === 'tab-switcher') {
      // What leaving the switcher undoes, without telling the overlay.
      if (this.outlineTarget) this.outlineCancel();
      this.currentMode = 'hidden';
      this.syncOverlayBlur();
    }
    // Twice: closing find or the switcher gives way to a waiting sign-in prompt (authMode), and
    // leaving that cancels it, as a tab switch does.
    if (this.currentMode !== 'hidden') this.setUiMode('hidden');
    if (this.currentMode !== 'hidden') this.setUiMode('hidden');
    this.endPendingShow(false);
    const now = Date.now();
    for (const tab of this.tabs.values()) {
      if (!tab.view) continue;
      if (park && this.runsInFront(tab)) {
        // To the bottom: the next tab set's tab comes in front of it.
        win.contentView.addChildView(tab.view, 0);
        continue;
      }
      tab.lastSeenAt ??= now;
      // Hidden, as a background tab is: the lifecycle counts it out of sight, and attachTo shows
      // the active one again (syncTabVisibility).
      tab.view.setVisible(false);
      if (!win.isDestroyed()) {
        try {
          win.contentView.removeChildView(tab.view);
        } catch (e) {}
      }
    }
    if (windowSpace.get(win) === this) windowSpace.delete(win);
    this.mainWindow = null;
    this.uiView = null;
    // Its window may be closing (main.ts keeps a named space): its pages are not going with it.
    this.windowClosing = false;
    if (park) {
      this.parkedIn = win;
      let parked = parkedSpaces.get(win);
      if (!parked) parkedSpaces.set(win, parked = new Set());
      parked.add(this);
    }
    this.onStateChange();
  }

  /** Whether the tab runs as if in front, its view visible though not on top: kept awake, or shared with an agent (its screenshots need a page that draws). */
  private runsInFront(tab: TabData): boolean {
    const wc = tab.view?.webContents;
    return !!wc && !wc.isDestroyed() && (tab.keepAwake === true || agentTabState(wc) !== undefined);
  }

  /** No window holds this tab set's views any more (parkedIn): attachTo moves them, or their window closed. */
  private leaveParking() {
    const win = this.parkedIn;
    if (!win) return;
    parkedSpaces.get(win)?.delete(this);
    this.parkedIn = null;
  }

  /** The window that held this detached tab set's views closed: they go on running hidden. */
  private unpark() {
    this.leaveParking();
    this.syncTabVisibility();
  }

  /** The views parked in a window (parkedIn) take that window's tab bounds. */
  private fitParked() {
    const win = this.parkedIn;
    if (!win || win.isDestroyed()) return;
    const bounds = this.tabBounds(win);
    const radius = pageRadius(win);
    const children = win.contentView.children;
    for (const tab of this.tabs.values()) {
      if (!tab.view || !children.includes(tab.view)) continue;
      tab.view.setBounds(bounds);
      tab.view.setBorderRadius(radius);
    }
  }

  /** Every page put to sleep, as tabLifecycle.ts would: a named space whose window closed. Detach first. */
  public sleepAll() {
    for (const [id, tab] of this.tabs) if (tab.view) this.sleepTab(id);
  }

  /** Close every page without closing the tabs: a space dropped from the list (main.ts), no window showing it, and every space on quit (will-quit). */
  public discard() {
    const parked = this.parkedIn;
    if (parked && !parked.isDestroyed()) {
      for (const tab of this.tabs.values()) {
        try {
          if (tab.view) parked.contentView.removeChildView(tab.view);
        } catch (e) {}
      }
    }
    this.leaveParking();
    this.windowClosing = true;
    this.closePages();
  }

  /**
   * What a window does for the tab set it shows, set up once per window. Which tab set that is
   * can change (detach, attachTo), so each handler asks the window for its own (windowSpace).
   */
  private static wireWindow(win: BrowserWindow) {
    if (wiredWindows.has(win)) return;
    wiredWindows.add(win);
    const space = () => windowSpace.get(win);
    const updateBounds = () => space()?.updateBounds();
    win.on('resize', updateBounds);
    // No page border in full screen (pageBorder.ts); no title bar strip while a page is in full
    // screen (windowControls.ts), which in a window already in full screen comes without the others.
    win.on('enter-full-screen', updateBounds);
    win.on('leave-full-screen', updateBounds);
    win.on('enter-html-full-screen', updateBounds);
    win.on('leave-html-full-screen', updateBounds);
    win.on('close', () => {
      const s = space();
      if (s) s.windowClosing = true;
    });
    // A view's webContents outlives its window unless closed (measured, Electron 45): the overlay
    // and each tab's page kept their renderer, ~70 MB apiece, until quit. Tab sets parked in the
    // window keep theirs, hidden.
    win.on('closed', () => {
      space()?.closePages();
      for (const parked of [...(parkedSpaces.get(win) ?? [])]) parked.unpark();
    });

    // The window's own webContents (the title bar strip, or an empty page while the strip is not
    // pinned, windowControls.ts) has nothing to type into, yet takes the keyboard: when the strip loads, on a click on
    // it, and on macOS whenever the window becomes key (Cmd+Tab back, Cmd+`, a closed sheet).
    // Electron's BrowserWindow::OnWindowFocus calls RestoreFocus on it, which, with no
    // WebContentsViewDelegate to restore from, focuses it. Hand the keyboard back to what is in
    // front. Only in the key window: WebContents.focus() brings its window to the front.
    const handBackFocus = () => setImmediate(() => {
      if (win.isDestroyed() || !win.isFocused()) return;
      if (win.webContents.isFocused()) space()?.focusFront();
    });
    win.webContents.on('focus', handBackFocus);
    win.on('focus', handBackFocus);
    // The auto-hiding strip (titleBarAutoHide.ts) takes it on a click too.
    onTitleBarFocus(win, () => {
      if (!win.isDestroyed() && win.isFocused()) space()?.focusFront();
    });
    // The notices' view (toast.ts), once the window's own pages have started.
    setTimeout(() => prepareToast(win), TOAST_PREPARE_DELAY_MS);
    // Where the link under the pointer goes, while ⌥ is held (linkHint.ts).
    watchLinkHint(win, {
      front: () => {
        const s = space();
        // While a tab waits to show, the page on screen takes no clicks (pendingShow): no hint on its links.
        if (!s || s.currentMode !== 'hidden' || s.pendingShow) return undefined;
        const wc = s.activeWebContents();
        return wc && !wc.isDestroyed() ? wc : undefined;
      },
      area: () => space()?.tabBounds() ?? { x: 0, y: 0, width: 0, height: 0 },
      handBackFocus: () => {
        if (!win.isDestroyed() && win.isFocused()) space()?.focusFront();
      },
      tabs: () => {
        const s = space();
        return s ? s.openOrder.flatMap((id) => {
          const t = s.tabs.get(id);
          return t ? [{ id, url: t.url, title: t.title }] : [];
        }) : [];
      },
      showTab: (id) => {
        const s = space();
        if (win.isDestroyed() || !s?.tabs.has(id)) return;
        if (!win.isFocused()) win.focus();
        s.switchToTab(id);
      },
      lastVisit: (url) => space()?.historyManager.lastVisit(url),
      openInBackground: (url) => {
        const s = space();
        if (!s) return;
        s.openTabInBackground(url, s.frontTabId() ?? undefined);
        s.toastOpenedInBackground(url);
      },
      copy: (text, notice) => {
        clipboard.writeText(text).then(
          () => space()?.showToast(notice, text),
          (err) => console.error('[linkHint] copy failed:', err),
        );
      },
    });
  }

  /** Give the keyboard to what is in front: the open overlay, else the active tab. */
  public focusFront() {
      if (!this.uiView) return;
      const wc = this.currentMode !== 'hidden' ? this.uiView.webContents : this.activeWebContents();
      if (wc && !wc.isDestroyed()) wc.focus();
  }

  /** The views' area: the content area below the optional title bar strip. The overlay takes all of it. */
  private viewBounds(win: BrowserWindow | null = this.mainWindow): Electron.Rectangle {
      if (!win || win.isDestroyed()) return { x: 0, y: 0, width: 0, height: 0 };
      const { width, height } = win.getContentBounds();
      const top = titleBarInset(win);
      return { x: 0, y: top, width, height: Math.max(0, height - top) };
  }

  /** Bounds of the tab views: the views' area inside the page border (pageBorder.ts). */
  private tabBounds(win: BrowserWindow | null = this.mainWindow): Electron.Rectangle {
      if (!win || win.isDestroyed()) return { x: 0, y: 0, width: 0, height: 0 };
      return pageBounds(win, this.viewBounds(win));
  }

  /** Show the active tab's URL, load state and back/forward availability in the title bar strip, and the space's colour. */
  public updateTitleBar() {
      if (!this.mainWindow) return;
      const tab = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
      const wc = tab?.view?.webContents;
      const nh = tab?.navHistory;
      const history = this.liveHistory(tab);
      setTitleBarInfo(this.mainWindow, {
          // A local file as its path, ~ for the home folder (src/shared/address.ts).
          url: tab ? addressText(tab.url, app.getPath('home')) : '',
          // A file without a <title> of its own: its name is in the path already.
          title: tab && !titleIsFileName(tab.url, tab.title) ? tab.title : '',
          favicon: tab?.favicon,
          file: (tab && fileKind(tab.url)) ?? undefined,
          // browser:// pages get no load listeners (initTabView), so they never spin.
          loading: !!wc && !wc.isDestroyed() && !this.isInternalUrl(tab!.url) && wc.isLoading(),
          // Chromium skips entries a page pushed without a user gesture, so ask it rather than compare indices.
          canGoBack: this.backClosesTab(tab) || (history ? history.canGoBack() : !!nh && nh.currentIndex > 0),
          backClosesTab: this.backClosesTab(tab),
          pinned: !!tab?.pinned,
          canGoForward: history ? history.canGoForward() : !!nh && nh.currentIndex < nh.entries.length - 1,
          pageColor: tab?.view && !this.isInternalUrl(tab.url) ? pageColor(tab.view, () => this.updateTitleBar()) : null,
          agent: wc && !wc.isDestroyed() ? agentTabState(wc) : undefined,
          spaceColor: this.space.color,
      });
  }

  /** A click on a title bar button, then the focus the click took goes back to what is in front. */
  public titleBarAction(action: TitleBarAction) {
      const activeWc = () => (this.activeTabId ? this.tabs.get(this.activeTabId)?.view?.webContents : undefined);
      // Panel buttons toggle: a second click closes the panel they opened.
      const togglePanel = (mode: UiMode, show: () => void) => (this.currentMode === mode ? this.hideUi() : show());
      // The URL and New Tab share the omnibar: the other's click turns it over instead of closing it.
      const toggleOmnibar = (intent: OmnibarIntent) =>
          (this.currentMode === 'omnibar' && this.omnibarIntent === intent ? this.hideUi() : this.showOmnibar(intent));
      switch (action) {
          case 'back': this.goBack(); break;
          case 'forward': this.goForward(); break;
          case 'reload': this.reloadActiveTab(); break;
          case 'hard-reload': this.reloadActiveTab(true); break;
          case 'stop': { const wc = activeWc(); if (wc && !wc.isDestroyed()) wc.stop(); break; }
          // A click on the URL or the title: ⌘L, the omnibar on the current tab.
          case 'open-url': toggleOmnibar('current-tab'); break;
          case 'new-tab': toggleOmnibar('new-tab'); break;
          case 'tabs': togglePanel('tab-switcher', () => this.showTabSwitcher('search')); break;
          case 'history': togglePanel('history', () => this.showHistory()); break;
          case 'extensions': togglePanel('extensions', () => this.showExtensions()); break;
          case 'settings': this.showSettings(); break;
          // The active tab, which the button shows, even while the switcher is open (Pin / Unpin Tab takes its selected row there).
          case 'pin-tab': if (this.activeTabId) this.setPinned(this.activeTabId, !this.tabs.get(this.activeTabId)?.pinned); break;
          // The cross right of the URL: ⌘W on the active tab (a pinned one only unloads).
          case 'close-tab': this.closeCurrentTab(); break;
          case 'downloads': this.showDownloads(); break;
          // Updates waiting, or extensions Google turned off: the page lists those first
          case 'extension-notice': this.openTab('browser://extensions'); break;
          // Window buttons, drawn by the strip outside macOS (titleBarPage.ts).
          case 'minimize': this.mainWindow?.minimize(); return;
          case 'maximize':
              if (this.mainWindow?.isMaximized()) this.mainWindow.unmaximize();
              else this.mainWindow?.maximize();
              break;
          case 'close': this.mainWindow?.close(); return;
      }
      // Settings may have switched tabs: look the target up after the action.
      this.focusFront();
  }

  public updateBounds() {
      const win = this.mainWindow;
      if (!win) this.fitParked();
      if (!win || !this.uiView || win.isDestroyed()) return;
      const area = this.viewBounds();
      this.uiView.setBounds(area);
      // The tabs inside the page border (pageBorder.ts), with rounded corners.
      const bounds = pageBounds(win, area);
      const radius = pageRadius(win);
      for (const tab of this.tabs.values()) {
          if (tab.view) {
            tab.view.setBounds(bounds);
            tab.view.setBorderRadius(radius);
          }
      }
      this.pendingShow?.shield.setBounds(bounds);
      // Views other tab sets parked in this window (parkedIn) keep its size too.
      for (const parked of parkedSpaces.get(win) ?? []) parked.fitParked();
      this.sendPageFrame();
  }

  /** The last page frame sent to the overlay (sendPageFrame), as JSON. */
  private sentPageFrame = '';

  /**
   * Where the page lies in the overlay, which covers the border too: its inset from the overlay's
   * edges and its corner radius. The overlay's shade (App.tsx) covers the page only. Sent when it
   * changes, and on every open of the overlay (`force`), which may have reloaded meanwhile.
   */
  private sendPageFrame(force = false) {
      const win = this.mainWindow;
      if (!win || !this.uiView || win.isDestroyed()) return;
      const area = this.viewBounds();
      const frame = { inset: pageBounds(win, area).x - area.x, radius: pageRadius(win) };
      const json = JSON.stringify(frame);
      if (!force && json === this.sentPageFrame) return;
      this.sentPageFrame = json;
      if (!this.uiView.webContents.isDestroyed()) this.uiView.webContents.send('page-frame', frame);
  }

  /** Check if a URL is an internal browser:// page */
  private isInternalUrl(url: string): boolean {
    return url.startsWith(`${BROWSER_SCHEME}://`);
  }

  /** Load the renderer HTML for an internal page */
  private loadInternalPage(view: WebContentsView, url: string) {
    const page = url.replace(`${BROWSER_SCHEME}://`, '');
    if (isDev) {
      view.webContents.loadURL(`http://localhost:5173/#/${page}`);
    } else {
      view.webContents.loadFile(path.join(__dirname, '../renderer/index.html'), { hash: `/${page}` });
    }
  }

  private initTabView(id: string) {
    const tab = this.tabs.get(id);
    if (!tab || tab.view) return;

    const isInternal = this.isInternalUrl(tab.url);
    const settings = this.getSettings();

    console.log(`[TabManager] Initializing view for tab: ${id} (${tab.url})${isInternal ? ' [internal]' : ''}`);

    const adopted = tab.adopt;
    tab.adopt = undefined;
    const view = new WebContentsView({
      // A page's popup: Chromium created it with the preferences of setWindowOpenHandler below.
      // Only when there is one: `webContents: undefined` throws.
      ...(adopted ? { webContents: adopted } : {}),
      webPreferences: {
        preload: path.join(__dirname, isInternal ? '../preload/preload-ui.js' : '../preload/preload-tab.js'),
        nodeIntegration: false,
        contextIsolation: true,
        javascript: isInternal ? true : settings.enableJavascript !== false,
      }
    });
    // The manager the tab is in now. A tab moves to another window with its page (moveTabTo), so
    // the page's handlers ask for it instead of keeping `this`; the tab keeps its id.
    const wc = view.webContents;
    tabOwners.set(wc, this);
    const owner = (): TabManager => tabOwners.get(wc) ?? this;

    if (!isInternal) {
      // ── Regular web-tab event handlers ──
      registerContextMenu(view.webContents, {
        openInNewTab: (url) => {
          owner().openTabInBackground(url, id);
          owner().toastOpenedInBackground(url);
        },
        openInNewTabAndSwitch: (url) => owner().openTab(url, true, id),
        notice: (text, detail) => owner().showToast(text, detail),
      });

      // A page whose beforeunload cancels leaving (YouTube Music while it plays) asks, as Chrome
      // does, instead of silently staying put (beforeUnload.ts).
      watchBeforeUnload(view.webContents, () => owner().mainWindow);

      // window.open and links to a new tab become tabs that show the webContents Chromium created for
      // them, so `window.opener`, postMessage and the popup's window.close() keep working (sign-in
      // and payment popups need them). A popup's window.close() destroys its webContents, and the
      // tab closes with it (the 'destroyed' handler below).
      view.webContents.setWindowOpenHandler(({ url, disposition, referrer, postBody }) => {
        if (owner().isInternalUrl(url)) {
          owner().openTab(url, true, id);
          return { action: 'deny' };
        }
        // ⌘-click or middle-click on a link: a background tab, which Chromium gives no opener. Its
        // page loads in a view of our own: one Chromium created never reads hidden, whatever its
        // view does (syncTabVisibility). A window.open() made with ⌘ held loses its opener here.
        if (disposition === 'background-tab') {
          const newId = owner().openTabInBackground(url, id, {
            httpReferrer: referrer,
            ...(postBody ? {
              postData: postBody.data,
              extraHeaders: `Content-Type: ${postBody.contentType}${postBody.boundary ? `; boundary=${postBody.boundary}` : ''}`,
            } : {}),
          });
          // A shared tab's page shares the tabs it opens (agentAccess.ts).
          const opened = owner().tabs.get(newId)?.view?.webContents;
          if (opened) shareOpenedTab(view.webContents, opened);
          owner().toastOpenedInBackground(url);
          return { action: 'deny' };
        }
        return {
          action: 'allow',
          // Closing the opener tab leaves its popups open, as in Chrome.
          outlivesOpener: true,
          overrideBrowserWindowOptions: {
            webPreferences: { preload: path.join(__dirname, '../preload/preload-tab.js') },
          },
          createWindow: (options) => {
            // Electron passes the new webContents in `options`, though its types leave it out.
            const adopt = (options as { webContents?: Electron.WebContents }).webContents;
            if (!adopt) throw new Error('Sygn: window.open without a webContents');
            const newId = owner().openTab(url, true, id, adopt);
            shareOpenedTab(view.webContents, adopt);
            return owner().tabs.get(newId)?.view?.webContents ?? adopt;
          },
        };
      });

      view.webContents.on('page-title-updated', (_e, title) => {
        const t = owner().tabs.get(id);
        if (t) {
          t.title = title;
          // At its pinned page: the title it shows when unloaded there (closePinnedTab).
          if (t.pinned && t.url === t.pinned.url) t.pinned.title = title;
          if (id === owner().activeTabId) owner().updateTitleBar();
          owner().broadcastTabsUpdate();
          owner().onStateChange();
          // An error page's title (the host) is no visit.
          if (!showsLoadError(view.webContents)) owner().historyManager.addVisit(t.url, title);
        }
      });

      // The page's icon (favicon.ts), fetched in main. `iconRequest` drops an icon that arrives
      // after the page listed others or the tab moved to another site.
      let iconRequest = 0;
      view.webContents.on('page-favicon-updated', (_e, urls) => {
        const request = ++iconRequest;
        loadFavicon(view.webContents.session, urls).then(icon => {
          const t = owner().tabs.get(id);
          if (!t || request !== iconRequest || t.favicon === icon) return;
          t.favicon = icon;
          if (t.pinned && t.url === t.pinned.url) t.pinned.favicon = icon;
          if (id === owner().activeTabId) owner().updateTitleBar();
          owner().broadcastTabsUpdate();
          owner().onStateChange();
        });
      });

      view.webContents.on('did-navigate', (_e, url) => {
        const t = owner().tabs.get(id);
        if (t) {
          // Another site's icon is not this page's: none until the page lists its own.
          if (originOf(url) !== originOf(t.url)) {
            t.favicon = undefined;
            iconRequest++;
          }
          t.url = url;
          // Until the page names itself (page-title-updated), what Chromium shows for it: the
          // entry's title, else its file name or address. A page without <title> (an image, a
          // text file, a video) never does, and kept the title of the page before it.
          t.title = view.webContents.getTitle();
          owner().syncNavHistory(t);
          if (id === owner().activeTabId) owner().recordLocation();
          owner().broadcastTabsUpdate();
          owner().onStateChange();
          owner().historyManager.addVisit(url, t.title);
        }
      });

      view.webContents.on('did-navigate-in-page', (_e, url, isMainFrame) => {
        const t = owner().tabs.get(id);
        // A subframe's fragment change is not the tab's: only the main frame moves the tab.
        if (t && isMainFrame) {
          t.url = url;
          owner().syncNavHistory(t);
          if (isMainFrame && id === owner().activeTabId) owner().recordLocation();
          owner().broadcastTabsUpdate();
          owner().onStateChange();
          owner().historyManager.addVisit(url, t.title);
        }
      });

      // A failed load commits an error page under the failed URL, with no did-navigate
      // (loadErrors.ts): the tab moves there all the same, and preload-tab draws the page.
      watchLoadErrors(view.webContents, () => {
        const t = owner().tabs.get(id);
        if (!t || view.webContents.isDestroyed()) return;
        const url = view.webContents.getURL();
        if (originOf(url) !== originOf(t.url)) {
          t.favicon = undefined;
          iconRequest++;
        }
        t.url = url;
        owner().syncNavHistory(t);
        if (id === owner().activeTabId) {
          owner().recordLocation();
          owner().updateTitleBar();
        }
        owner().broadcastTabsUpdate();
        owner().onStateChange();
      });

      // HTTP authentication: the overlay's sign-in prompt (httpAuth.ts), once this tab is in front.
      view.webContents.on('login', (event, details, authInfo, callback) => {
        event.preventDefault();
        queueAuthRequest(view.webContents, details, authInfo, callback);
        if (id === owner().activeTabId && owner().currentMode === 'hidden') owner().setUiMode('auth');
      });

      // After the handlers above, which update tab.url first.
      const refreshTitleBar = () => { if (id === owner().activeTabId) owner().updateTitleBar(); };
      view.webContents.on('did-start-loading', refreshTitleBar);
      view.webContents.on('did-stop-loading', refreshTitleBar);
      view.webContents.on('did-navigate', refreshTitleBar);
      view.webContents.on('did-navigate-in-page', refreshTitleBar);

      // The page dims while it navigates away (pageLoadDim.ts). A finished or failed load counts as
      // painted, for pages that never paint content (blank, an error, a download).
      dimWhileNavigating(view.webContents, () => owner().pageLoadDim());
      view.webContents.on('did-stop-loading', () => owner().tabPainted(view.webContents));

      // Apply page zoom setting to new tab
      if (settings.pageZoom && settings.pageZoom !== 100) {
        view.webContents.setZoomFactor(settings.pageZoom / 100);
      }
      // Pinch to zoom on the trackpad, which Electron turns off. It outlives reloads and
      // navigations to other sites (another renderer); tested.
      view.webContents.setVisualZoomLevelLimits(1, PINCH_ZOOM_MAX).catch(() => {});

      const nh = tab.navHistory;
      if (adopted) {
        // Chromium loads a popup itself (window.open's URL, or nothing until its opener writes it).
      } else if (tab.savedEntries || nh.entries.length > 1) {
        // A restored tab: rebuild Chromium's own history, with page state (scroll, forms) where saved.
        const entries = nh.entries.map((url, i) => {
          const saved = tab.savedEntries?.[i];
          return saved?.url === url ? saved : { url, title: '' };
        });
        view.webContents.navigationHistory.restore({ entries, index: nh.currentIndex }).catch(() => {});
        tab.savedEntries = undefined;
      } else {
        view.webContents.loadURL(tab.url, tab.load);
        tab.load = undefined;
      }
    } else {
      // ── Internal browser:// page ──
      tab.title = internalPageTitle(tab.url);
      this.loadInternalPage(view, tab.url);
    }

    if (tab.muted) view.webContents.setAudioMuted(true);
    // Keeps the switcher's audio icon current while it is open.
    view.webContents.on('audio-state-changed', () => owner().broadcastTabsUpdate());
    view.webContents.on('render-process-gone', (_e, details) => void owner().tabCrashed(id, details));
    view.webContents.on('unresponsive', () => void owner().tabHung(id));
    // What keeps the page as it is: sound, the camera, an unread count in its title (tabLifecycle.ts).
    watchTabForLifecycle(view.webContents);
    // Runs as if in front, focused too (tabKeepAwake.ts).
    if (tab.keepAwake) keepPageFocused(view.webContents, true);
    // A popup's window.close() destroys its webContents: the tab goes with it, back to the tab in
    // MRU order (a pinned one stays, at its pinned page). Registered before trackTab, whose own
    // echo (removeTab) then finds nothing. Not while the window closes: main.ts has dropped this
    // manager by then, nor for a tab put to sleep: sleepTab takes its view away first.
    view.webContents.once('destroyed', () => {
      if (!owner().windowClosing && owner().tabs.get(id)?.view === view) owner().closeTabOrUnload(id);
    });

    tab.view = view;
    // A tab set no window shows: its page loads out of any window, hidden, and extensions see it
    // once it is shown (attachTo).
    if (!this.mainWindow) return;
    this.mainWindow.contentView.addChildView(view);
    this.updateBounds();
    // Hidden unless it is the tab in front: a background tab's page loads, but draws nothing.
    this.syncTabVisibility();
    trackTab(view.webContents, this.mainWindow);
  }

  /**
   * Open a new tab and switch to it.
   * @param afterCurrent If true, insert after the current tab in open order (for links).
   *                     If false, append to end (for Cmd+T / omnibar new-tab).
   * @param openerId The tab whose page opened this one (see TabData.openerId).
   * @param adopt The webContents Chromium created for a page's popup (see TabData.adopt).
   */
  public openTab(url: string, afterCurrent: boolean = false, openerId?: string, adopt?: Electron.WebContents): string {
    // Intercept internal browser:// URLs
    if (this.isInternalUrl(url)) {
      return this.openInternalPage(url);
    }

    const finalUrl = adopt ? url : withScheme(url);
    const id = newTabId();

    this.tabs.set(id, { id, url: finalUrl, title: 'Loading...', navHistory: { entries: [finalUrl], currentIndex: 0 }, openerId, adopt });
    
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
    // Opened from a pinned tab: first after the Pinned section.
    this.sortPinnedFirst();

    // switchToTab handles adding to switchHistory
    const settings = this.getSettings();
    if (settings.switchToNewTab === false && this.activeTabId && !afterCurrent) {
      // Open in background when setting is off and it's a user-initiated new tab
      this.switchHistory.splice(1, 0, id);
      this.initTabView(id);
      this.keepFrontOnTop();
    } else {
      this.switchToTab(id);
    }
    this.broadcastTabsUpdate();
    this.onStateChange();
    return id;
  }

  /**
   * Open a new tab in the background (don't switch to it).
   * Always inserts after the current tab in open order.
   * Inserts at position 1 in switch history (behind current).
   */
  public openTabInBackground(url: string, openerId?: string, load?: Electron.LoadURLOptions): string {
    const finalUrl = withScheme(url);
    const id = newTabId();

    this.tabs.set(id, { id, url: finalUrl, title: 'Loading...', navHistory: { entries: [finalUrl], currentIndex: 0 }, openerId, load });
    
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
    this.sortPinnedFirst();

    // Add to switch history at position 1 (behind current, so closing
    // current tab will land on the most recently opened background tab)
    if (this.switchHistory.length > 0) {
      this.switchHistory.splice(1, 0, id);
    } else {
      this.switchHistory.push(id);
    }
    
    this.initTabView(id);
    this.keepFrontOnTop();

    this.broadcastTabsUpdate();
    this.onStateChange();
    return id;
  }

  /**
   * From the omnibar (⌘Enter, ⌘-click or middle-click on a row): a new tab behind the current one,
   * as a ⌘-clicked link opens, with the same notice. Typed, so without an opener.
   */
  public openUrlInBackground(url: string) {
    this.openTabInBackground(url);
    this.toastOpenedInBackground(url);
  }

  /**
   * Local files and links (localFiles.ts: dropped on the window, chosen with ⌘O, a path typed in
   * the omnibar) open in new tabs right after the current one, in their order, the current tab
   * their opener: back in such a tab closes it and comes back.
   * Links come to the front at once, the first of them. Files load in the background, and the
   * first of them that shows a page (or fails to load) comes to the front once it has committed:
   * a file Chromium does not show becomes a download instead (downloads.ts), and its tab closes
   * unseen (closeUnloadedTab). Once every file has settled, a notice counts the tabs left behind.
   */
  public openFilesAndLinks({ files, folders, links }: FilesAndLinks) {
    const opener = this.activeTabId;
    // In reverse: each goes right after the current tab.
    const openAll = (urls: string[]) => [...urls].reverse().map(url => this.openTabInBackground(url, opener ?? undefined)).reverse();

    if (links.length) {
      const ids = openAll(links);
      this.switchToTab(ids[0]);
      const others = ids.length - 1;
      if (others) this.showToast(others === 1 ? 'Another link opened in a background tab' : `${others} more links opened in background tabs`);
    }

    if (files.length) {
      const ids = openAll(files);
      // Per file, in drop order: undefined while it loads, then whether it shows a page.
      const shows: (boolean | undefined)[] = ids.map(() => undefined);
      let shownId: string | undefined;
      let given = false;
      const showFirst = () => {
        if (given) return;
        const at = shows.findIndex(s => s !== false);
        // Still waiting for an earlier file, or none shows a page.
        if (at < 0 || shows[at] === undefined) return;
        given = true;
        // Not once the user has gone to another tab meanwhile.
        if (this.activeTabId !== opener) return;
        shownId = ids[at];
        this.switchToTab(shownId);
      };
      const settled = ids.map((id, i) => new Promise<void>(resolve => {
        const wc = this.tabs.get(id)?.view?.webContents;
        let done = false;
        const settle = (showsPage: boolean) => {
          if (done) return;
          done = true;
          if (wc && !wc.isDestroyed()) {
            wc.off('did-navigate', navigated);
            wc.off('did-fail-load', failed);
            wc.off('destroyed', gone);
          }
          shows[i] = showsPage && this.tabs.has(id);
          showFirst();
          resolve();
        };
        const navigated = () => settle(true);
        const failed = (_e: Electron.Event, code: number, _desc: string, _url: string, isMainFrame: boolean) => {
          if (isMainFrame && code !== -3) settle(true);
        };
        const gone = () => settle(false);
        if (!wc) return settle(false);
        wc.on('did-navigate', navigated);
        wc.on('did-fail-load', failed);
        wc.once('destroyed', gone);
        setTimeout(() => settle(false), LOCAL_FILE_MAX_WAIT_MS);
      }));
      void Promise.all(settled).then(() => {
        if (!shownId) return;
        const others = ids.filter(id => id !== shownId && this.tabs.has(id)).length;
        if (others) this.showToast(others === 1 ? 'Another file opened in a background tab' : `${others} more files opened in background tabs`);
      });
    }

    if (folders.length) {
      this.showToast(folders.length === 1 ? 'A folder does not open in a tab' : 'Folders do not open in tabs', folders.join(', '));
    }
  }

  /**
   * A tab opened for a file that became a download (downloads.ts → localFiles.ts) has shown
   * nothing: it closes, with no place on ⌘⇧T's stack (closedTabs.ts). False for a tab that holds a page.
   */
  public closeUnloadedTab(wc: Electron.WebContents): boolean {
    const id = this.findTabIdByWebContentsId(wc.id);
    if (!id || wc.getURL() !== '') return false;
    this.closeTab(id, false, false);
    return true;
  }

  /**
   * The user opened a link in a background tab (⌘-click, middle-click, the context menu), which
   * nothing on screen shows: a notice says so, and counts the tabs opened while it shows. Ctrl+Tab
   * goes to the newest one, second in MRU order (openTabInBackground).
   */
  private toastOpenedInBackground(url: string) {
    const now = Date.now();
    const recent = this.openedInBackground && now - this.openedInBackground.at < BACKGROUND_TOAST_COUNT_MS;
    const count = recent ? this.openedInBackground!.count + 1 : 1;
    this.openedInBackground = { count, at: now };
    const address = url.replace(/^https?:\/\//, '');
    this.showToast(count === 1 ? 'Opened in a background tab' : `${count} links opened in background tabs`, address);
  }

  /**
   * initTabView put a background tab's view on top: put back the view that was in front (the
   * active tab's, or the one a new tab waits under) and keep the keyboard on the active tab.
   */
  private keepFrontOnTop() {
    const front = this.frontTabId() ? this.tabs.get(this.frontTabId()!)?.view : undefined;
    // Adding a child again only reorders it; removing it first would hide its page for a moment.
    if (!this.mainWindow) return;
    if (front) this.mainWindow.contentView.addChildView(front);
    if (front && this.pendingShow) this.placeOver(this.pendingShow.shield, front);
    this.activeWebContents()?.focus();
  }

  public navigateActiveTab(url: string) {
    // Intercept internal browser:// URLs
    if (this.isInternalUrl(url)) {
      this.openInternalPage(url);
      return;
    }

    if (!this.activeTabId) {
        this.openTab(url);
        return;
    }

    // If the active tab is an internal page, open in a new tab instead of replacing
    const activeTab = this.tabs.get(this.activeTabId);
    if (activeTab && this.isInternalUrl(activeTab.url)) {
      this.openTab(url);
      return;
    }
    
    if (activeTab) {
        const finalUrl = withScheme(url);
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
    if (this.activeTabId) this.reloadTab(this.activeTabId, ignoreCache);
  }

  /** Reload a tab's page (⌘R for the active tab, Reload in a row's menu in the switcher); a tab asleep has none. */
  public reloadTab(id: string, ignoreCache: boolean = false) {
    const wc = this.tabWebContents(id);
    if (!wc) return;
    markReload(wc);
    if (ignoreCache) wc.reloadIgnoringCache();
    else wc.reload();
  }

  /** A tab's live page; none while it is asleep or its page is going. */
  public tabWebContents(id: string): Electron.WebContents | undefined {
    const wc = this.tabs.get(id)?.view?.webContents;
    return wc && !wc.isDestroyed() ? wc : undefined;
  }

  /**
   * A tab's page crashed (tabCrash.ts): the active tab asks whether to reload or close it; any
   * other tab reloads when it is switched to (switchToTab).
   */
  private async tabCrashed(id: string, details: Electron.RenderProcessGoneDetails) {
    const tab = this.tabs.get(id);
    if (!tab || !isCrash(details, tab.view?.webContents)) return;
    console.log(`[TabManager] Tab ${id} is gone (${details.reason}): ${tab.url}`);
    // A tab out of sight reloads when it is switched to (switchToTab).
    const win = this.mainWindow;
    if (id !== this.activeTabId || !win || win.isDestroyed()) return;
    const choice = await askAboutCrash(win, tab, details);
    const wc = this.tabs.get(id)?.view?.webContents;
    // Reloaded (Cmd+R) or closed while the sheet was open: nothing left to do.
    if (!wc || wc.isDestroyed() || !wc.isCrashed()) return;
    if (choice === 'reload') wc.reload();
    else if (choice === 'close') this.closeTabOrUnload(id);
  }

  /**
   * The active tab's page stopped answering (tabCrash.ts): wait, or end it and reload or close the
   * tab. A hung tab in the background asks once it is in front and gets input again.
   */
  private async tabHung(id: string) {
    const tab = this.tabs.get(id);
    const wc = tab?.view?.webContents;
    const win = this.mainWindow;
    if (!tab || !wc || id !== this.activeTabId || !win || win.isDestroyed()) return;
    console.log(`[TabManager] Tab ${id} is unresponsive: ${tab.url}`);
    const choice = await askAboutHang(win, tab, wc);
    const current = () => !wc.isDestroyed() && this.tabs.get(id)?.view?.webContents === wc;
    if (!current() || choice === 'wait') return;
    await exitHungPage(wc);
    if (!current()) return;
    if (choice === 'reload') wc.reload();
    else this.closeTabOrUnload(id);
  }

  /**
   * Toggle DevTools for whatever the user is looking at: the overlay when it is
   * visible, otherwise the active tab (see openDevTools).
   */
  public toggleDevTools() {
    const target = this.devToolsTarget();
    if (!target) return;
    if (target.isDevToolsOpened()) {
      target.closeDevTools();
    } else {
      this.openDevTools(target);
    }
  }

  /**
   * Chrome's ⌥⌘J / Ctrl+Shift+J: DevTools on the Console panel, for the same target as
   * toggleDevTools. Open DevTools switch to the Console and take focus instead of closing.
   * `DevToolsAPI.showPanel` is what Chrome's own DevToolsWindow calls; Electron emits
   * `devtools-opened` once the frontend has loaded.
   */
  public showConsole() {
    const target = this.devToolsTarget();
    if (!target) return;
    const showPanel = () => {
      const devTools = target.devToolsWebContents;
      if (devTools && !devTools.isDestroyed()) {
        devTools.executeJavaScript("DevToolsAPI.showPanel('console')").catch(() => {});
      }
    };
    if (target.isDevToolsOpened()) showPanel();
    else target.once('devtools-opened', showPanel);
    // Opens DevTools, or focuses open ones; for the overlay's this brings their window to the
    // front, which `devToolsWebContents.focus()` does not.
    this.openDevTools(target);
  }

  /**
   * A tab's DevTools dock inside its view, as Chrome's do: only DevTools that can dock get the
   * device toolbar (responsive mode), and only docked ones can show it. Without a `mode`
   * Electron docks them on the side last chosen in DevTools' ⋮ → Dock side (right at first).
   * The overlay's open detached: hiding the overlay removes its view, docked DevTools included.
   */
  private openDevTools(target: Electron.WebContents) {
    if (target === this.uiView?.webContents) target.openDevTools({ mode: 'detach' });
    else target.openDevTools();
  }

  /** What the user is looking at: the overlay when it is visible, otherwise the active tab. */
  private devToolsTarget(): Electron.WebContents | undefined {
    const target = this.currentMode !== 'hidden'
      ? this.uiView?.webContents
      : (this.activeTabId ? this.tabs.get(this.activeTabId)?.view?.webContents : undefined);
    return target && !target.isDestroyed() ? target : undefined;
  }

  /** Back in the active tab, or to its opener (backClosesTab). False when there is nothing to go back to. */
  public goBack(): boolean {
    const tab = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
    if (this.backClosesTab(tab)) {
      this.closeToOpener(tab!);
      return true;
    }
    const history = this.liveHistory(tab);
    if (!history?.canGoBack()) return false;
    history.goBack();
    return true;
  }

  /**
   * Back in a tab another tab's page opened, with nothing to go back to in its own history, closes
   * it and returns to the opener, as Chrome on Android does. Only for the active tab, whose place
   * the opener then takes, and only while the opener is open.
   */
  private backClosesTab(tab: TabData | undefined): boolean {
    if (!tab?.openerId || tab.pinned || tab.id !== this.activeTabId || !this.tabs.has(tab.openerId)) return false;
    const history = this.liveHistory(tab);
    return history ? !history.canGoBack() : tab.navHistory.currentIndex === 0;
  }

  /** Close the tab and show its opener (see backClosesTab). Returns the opener's webContents. */
  private closeToOpener(tab: TabData): Electron.WebContents | null {
    const openerId = tab.openerId!;
    // closeTab shows the most recent tab left: make that the opener.
    this.switchHistory = [tab.id, openerId, ...this.switchHistory.filter((t) => t !== tab.id && t !== openerId)];
    this.closeTab(tab.id);
    return this.tabs.get(openerId)?.view?.webContents ?? null;
  }

  /** False when there is nothing to go forward to. */
  public goForward(): boolean {
    const history = this.liveHistory(this.activeTabId ? this.tabs.get(this.activeTabId) : undefined);
    if (!history?.canGoForward()) return false;
    history.goForward();
    return true;
  }

  /** Move a tab to an entry of its history (the timeline does). A no-op for a tab without a view. */
  public goToHistoryIndex(tabId: string, index: number) {
    const history = this.liveHistory(this.tabs.get(tabId));
    if (history && index >= 0 && index < history.length() && index !== history.getActiveIndex()) {
      history.goToIndex(index);
    }
  }

  /** Chromium's history of a tab whose view exists. */
  private liveHistory(tab: TabData | undefined): Electron.NavigationHistory | undefined {
    const wc = tab?.view?.webContents;
    return wc && !wc.isDestroyed() ? wc.navigationHistory : undefined;
  }

  /** Copy Chromium's history of the tab into tab.navHistory. Call it before anything reads the mirror. */
  private syncNavHistory(tab: TabData) {
    const history = this.liveHistory(tab);
    if (!history) return;
    const entries = history.getAllEntries().map((e) => e.url);
    if (entries.length) tab.navHistory = { entries, currentIndex: Math.max(history.getActiveIndex(), 0) };
  }

  /* ────── Back/forward across tabs (the timeline) ────── */

  /** Record where the active tab is now. Called when it navigates and when a tab is switched to. */
  private recordLocation() {
    if (this.movingInTimeline || !this.activeTabId) return;
    const tab = this.tabs.get(this.activeTabId);
    if (!tab) return;
    const nh = tab.navHistory;
    const loc: TimelineLocation = { tabId: tab.id, index: nh.currentIndex, url: nh.entries[nh.currentIndex] ?? tab.url };
    const cur = this.timeline[this.timelinePos];
    if (cur && cur.tabId === loc.tabId && cur.index === loc.index) {
      // The same entry rewritten in place: a redirect, or the landing of a managed back/forward.
      cur.url = loc.url;
      return;
    }
    this.timeline.splice(this.timelinePos + 1);
    this.timeline.push(loc);
    if (this.timeline.length > TIMELINE_MAX) this.timeline.shift();
    this.timelinePos = this.timeline.length - 1;
  }

  /** Drop a closed tab's places, merging neighbours that become the same place. */
  private forgetLocations(tabId: string) {
    const kept: TimelineLocation[] = [];
    let pos = -1;
    this.timeline.forEach((loc, i) => {
      const prev = kept[kept.length - 1];
      const same = prev && prev.tabId === loc.tabId && prev.index === loc.index;
      if (loc.tabId !== tabId && !same) kept.push(loc);
      if (i === this.timelinePos) pos = kept.length - 1;
    });
    this.timeline = kept;
    this.timelinePos = pos;
  }

  /**
   * Go back (-1) or forward (1) across tabs: to the previous or next place in the
   * timeline, switching tabs and moving within a tab's history as needed. Skips
   * places that no longer exist (tab closed, or its history entry replaced).
   */
  public moveInTimeline(direction: -1 | 1): boolean {
    const target = this.timelineTarget(direction);
    if (!target) return false;
    this.timeline[target.pos].index = target.index;
    this.timelinePos = target.pos;
    this.goToLocation(target.tab, target.index);
    return true;
  }

  /** Whether back (-1) or forward (1) across tabs has a place to go: the swipe with ⌥ asks before it shows its arrow. */
  public canMoveInTimeline(direction: -1 | 1): boolean {
    return this.timelineTarget(direction) !== null;
  }

  /**
   * Back or forward across tabs by the swipe with ⌥ held (preload-tab). Returns the page that shows
   * the result, which the swipe's leftover inertia reaches next, or null if nothing happened.
   */
  public moveInTimelineByGesture(direction: -1 | 1): Electron.WebContents | null {
    return this.moveInTimeline(direction) ? this.activeWebContents() ?? null : null;
  }

  /** The nearest place back (-1) or forward (1) in the timeline that still exists, and its history index. */
  private timelineTarget(direction: -1 | 1): { pos: number; tab: TabData; index: number } | null {
    for (let i = this.timelinePos + direction; i >= 0 && i < this.timeline.length; i += direction) {
      const loc = this.timeline[i];
      const tab = this.tabs.get(loc.tabId);
      if (!tab) continue;
      const entries = tab.navHistory.entries;
      const index = entries[loc.index] === loc.url ? loc.index : entries.lastIndexOf(loc.url);
      if (index < 0) continue;
      if (tab.id === this.activeTabId && index === tab.navHistory.currentIndex) continue; // already here
      return { pos: i, tab, index };
    }
    return null;
  }

  private goToLocation(tab: TabData, index: number) {
    const nh = tab.navHistory;
    this.movingInTimeline = true;
    try {
      if (!tab.view) {
        // A restored tab that never loaded: have its first load be the wanted entry.
        nh.currentIndex = index;
        tab.url = nh.entries[index];
        this.switchToTab(tab.id);
      } else {
        if (tab.id !== this.activeTabId) this.switchToTab(tab.id);
        if (nh.currentIndex !== index) this.goToHistoryIndex(tab.id, index);
      }
    } finally {
      this.movingInTimeline = false;
    }
    this.updateTitleBar();
    this.onStateChange();
  }

  /**
   * @param keepUi Leave the open overlay on top and focused instead of hiding it
   *               (closing the active tab from the switcher keeps the switcher open).
   */
  public switchToTab(id: string, keepUi: boolean = false) {
    if (!this.tabs.has(id)) return;
    keepUi = keepUi && this.currentMode !== 'hidden';

    // Already on this tab and view is live — just close the UI
    if (id === this.activeTabId && this.tabs.get(id)?.view) {
      if (!keepUi) this.hideUi();
      return;
    }
    
    const targetTab = this.tabs.get(id)!;

    if (!targetTab.view) {
      this.initTabView(id);
    } else if (targetTab.view.webContents.isCrashed()) {
      // Its page crashed in the background (tabCrash.ts): it comes back.
      targetTab.view.webContents.reload();
    }

    const win = this.mainWindow;
    if (!win) {
      // No window shows this tab set: the tab is in front once one does (attachTo).
      this.activeTabId = id;
      this.switchHistory = [id, ...this.switchHistory.filter(tid => tid !== id)];
      this.recordLocation();
      this.onStateChange();
      return;
    }

    // A web page that has not painted yet waits under the tab in front, which dims; one that was
    // hidden waits there for its first frame (pendingShow).
    const cover = this.coverFor(targetTab, this.frontTabId());
    const under = cover ? undefined : this.revealUnder(targetTab, this.frontTabId());
    this.endPendingShow(false, cover?.id);

    this.activeTabId = id;
    this.updateTitleBar();

    // Update switch history: move to front (MRU)
    this.switchHistory = [id, ...this.switchHistory.filter(tid => tid !== id)];
    this.recordLocation();

    // Push Target Tab to top of stack, or just under the tab it waits under. Adding a child again
    // only reorders it; removing it first would hide its page for a moment.
    const content = win.contentView;
    if (cover) {
      this.placeUnder(targetTab.view!, cover.view!);
      dimPage(cover.view!.webContents, 'cover', this.pageLoadDim());
      this.pendingShow = { tabId: id, coverId: cover.id, dimmed: true, shield: this.shieldOver(cover.view!), timer: setTimeout(() => this.endPendingShow(true), NEW_TAB_MAX_WAIT_MS) };
    } else if (under) {
      this.placeUnder(targetTab.view!, under.view!);
      this.pendingShow = { tabId: id, coverId: under.id, dimmed: false, shield: this.shieldOver(under.view!), timer: setTimeout(() => this.endPendingShow(true), HIDDEN_TAB_MAX_WAIT_MS) };
    } else {
      content.addChildView(targetTab.view!);
    }
    this.syncTabVisibility();

    // Ensure bounds are correct after re-adding
    targetTab.view!.setBounds(this.tabBounds());
    
    markActiveTab(targetTab.view!.webContents);
    // Media its page held back in the background starts now (src/preload/backgroundMedia.ts).
    targetTab.view!.webContents.send('tab:shown');

    if (keepUi && this.uiView) {
      // The tab view was just added above the overlay: put the overlay back on top.
      try { content.removeChildView(this.uiView); } catch(e) {}
      content.addChildView(this.uiView);
      this.uiView.webContents.focus();
    } else {
      // Focus it and hide UI now that we switched
      targetTab.view!.webContents.focus();
      this.hideUi();
    }
    this.syncOverlayBlur();
    refreshLinkHint(win);
    this.onStateChange();
  }

  /* ────── A new tab waits under the dimmed tab in front (pageLoadDim.ts) ────── */

  /** Settings `pageLoadEffect`, `pageLoadBlurPx` and `pageLoadDimMs`, with out-of-range values clamped. */
  private pageLoadDim(): PageLoadDim {
    const s = this.getSettings();
    return {
      effect: s.pageLoadEffect === 'fade' || s.pageLoadEffect === 'off' ? s.pageLoadEffect : 'blur',
      blurPx: numberSetting(s.pageLoadBlurPx, 1, 40, 8),
      durationMs: numberSetting(s.pageLoadDimMs, 0, 1000, 150),
      // Goes into a stylesheet: only a plain #rrggbb.
      tintColor: /^#[0-9a-f]{6}$/i.test(s.pageLoadTintColor) ? s.pageLoadTintColor : '#000000',
      tintOpacity: numberSetting(s.pageLoadTintOpacity, 0, 100, 0),
    };
  }

  /**
   * While a dialog of the overlay is open (not the find bar), blur the tab in front when the
   * backdrop type asks for it (setting `overlayBackdropType`: 'blur' or 'both'). The overlay is a
   * view of its own and cannot see the page under it, so the page blurs itself (pageLoadDim.ts).
   * The shade is drawn by the overlay (App.tsx). Called whenever the mode or the tab in front changes.
   */
  private syncOverlayBlur() {
    const s = this.getSettings();
    const blur = s.overlayBackdropType === 'blur' || s.overlayBackdropType === 'both';
    const frontId = blur && this.currentMode !== 'hidden' && this.currentMode !== 'find' ? this.frontTabId() : null;
    const wc = frontId ? this.tabs.get(frontId)?.view?.webContents : undefined;
    const target = wc && !wc.isDestroyed() ? wc : null;
    if (target === this.overlayBlurred) return;
    if (this.overlayBlurred && !this.overlayBlurred.isDestroyed()) undimPage(this.overlayBlurred, 'overlay');
    this.overlayBlurred = target;
    if (target) {
      dimPage(target, 'overlay', {
        effect: 'blur',
        blurPx: numberSetting(s.overlayBackdropBlurPx, 1, 40, 8),
        durationMs: numberSetting(s.overlayBackdropMs, 0, 1000, 150),
        // The overlay draws its own shade over the blur ('both').
        tintColor: '#000000',
        tintOpacity: 0,
      });
    }
  }

  /** The tab whose page is in front: the active one, or the one a new tab waits under. */
  private frontTabId(): string | null {
    return this.pendingShow?.coverId ?? this.activeTabId;
  }

  /**
   * The tab `target` should wait under: the one in front, while `target` is a web page that has
   * not painted yet. None when the effect is off.
   */
  private coverFor(target: TabData, frontId: string | null): TabData | undefined {
    if (!frontId || frontId === target.id || this.pageLoadDim().effect === 'off' || this.isInternalUrl(target.url)) return undefined;
    const wc = target.view?.webContents;
    if (!wc || wc.isDestroyed() || this.painted.has(wc)) return undefined;
    const front = this.tabs.get(frontId);
    const frontWc = front?.view?.webContents;
    if (!frontWc || frontWc.isDestroyed() || frontWc.isCrashed()) return undefined;
    return this.mainWindow?.contentView.children.includes(front!.view!) ? front : undefined;
  }

  /**
   * The tab `target` should wait under until it draws a frame: the one in front, while `target`'s
   * view is hidden (syncTabVisibility) and its page has painted before. Shown at once, a page
   * loaded in the background would show blank until its first frame.
   */
  private revealUnder(target: TabData, frontId: string | null): TabData | undefined {
    if (!frontId || frontId === target.id || !target.view || target.view.getVisible()) return undefined;
    const wc = target.view.webContents;
    if (!wc || wc.isDestroyed() || wc.isCrashed() || !this.painted.has(wc)) return undefined;
    const front = this.tabs.get(frontId);
    const frontWc = front?.view?.webContents;
    if (!frontWc || frontWc.isDestroyed() || frontWc.isCrashed() || !front!.view!.getVisible()) return undefined;
    return this.mainWindow?.contentView.children.includes(front!.view!) ? front : undefined;
  }

  /**
   * Put `view` just under `above`, a child of the window. Adding a child again only reorders it,
   * to that index of the resulting list; removing it first would hide its page for a moment.
   */
  private placeUnder(view: WebContentsView, above: WebContentsView) {
    if (!this.mainWindow) return;
    const content = this.mainWindow.contentView;
    content.addChildView(view, content.children.filter(v => v !== view).indexOf(above));
  }

  /** Put `view` just over `below`, a child of the window. */
  private placeOver(view: View, below: WebContentsView) {
    if (!this.mainWindow) return;
    const content = this.mainWindow.contentView;
    content.addChildView(view, content.children.filter(v => v !== view).indexOf(below) + 1);
  }

  /**
   * An empty, invisible view right above `cover`, the page a tab waits under (pendingShow). That
   * page has lost the focus: a click on it would act on it and take the keyboard back from the
   * waiting tab. On macOS a plain View over a page takes the clicks, the pointer's moves and the
   * wheel, which go nowhere, and the keyboard stays where it is (tested with native events;
   * `before-mouse-event` lets the wheel through). Not tested on Windows and Linux.
   */
  private shieldOver(cover: WebContentsView): View {
    const shield = new View();
    shield.setBounds(this.tabBounds());
    this.placeOver(shield, cover);
    return shield;
  }

  /**
   * Only the tab in front, a tab waiting under it (pendingShow), tabs kept awake and tabs shared
   * with an agent render. Every other tab view is hidden, so its page reads `hidden`, draws no
   * frames and runs throttled timers, as a background tab does in Chrome; to Chromium a view
   * covered by another is still visible. An agent's tab keeps rendering: CDP's screenshot and
   * mouse input wait forever on a hidden page.
   */
  private syncTabVisibility() {
    // No window shows this tab set: nothing of it is on screen but the tabs that run as in front,
    // kept in the window it was detached from (parkedIn), under everything there.
    if (!this.mainWindow) {
      const park = this.parkedIn && !this.parkedIn.isDestroyed() ? this.parkedIn : null;
      for (const tab of this.tabs.values()) {
        const view = tab.view;
        const wc = view?.webContents;
        if (!view || !wc || wc.isDestroyed()) continue;
        const keep = !!park && this.runsInFront(tab);
        if (keep && !park!.contentView.children.includes(view)) {
          park!.contentView.addChildView(view, 0);
          view.setBounds(this.tabBounds(park));
        } else if (!keep && park) {
          try { park.contentView.removeChildView(view); } catch (e) {}
        }
        if (view.getVisible() !== keep) view.setVisible(keep);
        if (keep) {
          tab.lastSeenAt = undefined;
          pageOnScreen(wc);
        } else {
          tab.lastSeenAt ??= Date.now();
        }
      }
      return;
    }
    const shown = new Set([this.frontTabId(), this.pendingShow?.tabId]);
    for (const [id, tab] of this.tabs) {
      const view = tab.view;
      const wc = view?.webContents;
      if (!view || !wc || wc.isDestroyed()) continue;
      const visible = shown.has(id) || this.runsInFront(tab);
      if (view.getVisible() !== visible) view.setVisible(visible);
      if (visible) {
        tab.lastSeenAt = undefined;
        // Thaws it, and frozen tabs of its origin (tabLifecycle.ts)
        pageOnScreen(wc);
      } else {
        tab.lastSeenAt ??= Date.now();
      }
    }
  }

  /** URLs of the tabs whose views show: on screen, waiting to come in front, or an agent's. */
  public shownTabUrls(): string[] {
    const urls: string[] = [];
    for (const tab of this.tabs.values()) {
      if (tab.view?.webContents && !tab.view.webContents.isDestroyed() && tab.view.getVisible()) urls.push(tab.url);
    }
    return urls;
  }

  /**
   * Tabs tabLifecycle.ts may freeze, put to sleep or archive: those not on screen, loaded or
   * asleep. Never a tab kept awake, loaded or not yet.
   */
  public lifecycleCandidates(): LifecycleCandidate[] {
    const list: LifecycleCandidate[] = [];
    for (const [id, tab] of this.tabs) {
      // The active tab of a tab set no window shows is out of sight like the others.
      if (this.mainWindow && (id === this.activeTabId || id === this.frontTabId() || id === this.pendingShow?.tabId)) continue;
      if (tab.keepAwake) continue;
      const view = tab.view;
      const wc = view?.webContents;
      // Shown (an agent's tab), or its page is going
      if (view && (!wc || wc.isDestroyed() || view.getVisible())) continue;
      list.push({ id, url: tab.url, wc, lastSeenAt: tab.lastSeenAt ?? Date.now(), pinned: !!tab.pinned });
    }
    return list;
  }

  /**
   * Put a hidden tab to sleep (tabLifecycle.ts): keep its history with page state (scroll, form
   * values), as the session does, and close its page. It stays in both orderings and the
   * timeline, and switching to it loads it again from that history (initTabView), as a tab
   * restored from the session.
   */
  public sleepTab(id: string): boolean {
    const tab = this.tabs.get(id);
    const view = tab?.view;
    const wc = view?.webContents;
    if (!tab || !view || !wc || wc.isDestroyed() || view.getVisible()) return false;
    // In a tab set no window shows, the active tab may sleep too.
    if (this.mainWindow && (id === this.frontTabId() || id === this.pendingShow?.tabId)) return false;

    const { navHistory, navEntries } = this.sessionHistory(tab);
    if (navHistory) tab.navHistory = navHistory;
    tab.savedEntries = navEntries;
    // First, so the 'destroyed' handler of initTabView does not close the tab.
    tab.view = undefined;
    this.frameWaiters.delete(wc);
    try {
      (this.mainWindow ?? this.parkedIn)?.contentView.removeChildView(view);
    } catch (e) {}
    wc.close();

    this.broadcastTabsUpdate();
    this.onStateChange();
    return true;
  }

  /** The tab's page drew a frame after it was shown (preload's 'tab:frame'): a hidden tab waiting for that comes to the front. */
  public tabFramed(wc: Electron.WebContents) {
    const waiters = this.frameWaiters.get(wc);
    this.frameWaiters.delete(wc);
    for (const resolve of waiters ?? []) resolve();
    const pending = this.pendingShow;
    if (pending && !pending.dimmed && this.tabs.get(pending.tabId)?.view?.webContents === wc) this.endPendingShow(true);
  }

  /** Resolves when the page draws its next frame after being shown, or after `maxMs`. */
  private whenFramed(wc: Electron.WebContents, maxMs: number): Promise<void> {
    return new Promise(resolve => {
      const waiters = this.frameWaiters.get(wc) ?? [];
      waiters.push(resolve);
      this.frameWaiters.set(wc, waiters);
      setTimeout(() => {
        const left = this.frameWaiters.get(wc)?.filter(w => w !== resolve);
        if (left?.length) this.frameWaiters.set(wc, left);
        else this.frameWaiters.delete(wc);
        resolve();
      }, maxMs);
    });
  }

  /** The tab's page painted content (preload-tab) or finished loading: a new tab waiting for that comes to the front. */
  public tabPainted(wc: Electron.WebContents) {
    this.painted.add(wc);
    const pending = this.pendingShow;
    if (pending && this.tabs.get(pending.tabId)?.view?.webContents === wc) this.endPendingShow(true);
  }

  /**
   * Stop waiting: un-dim the tab in front (unless it is `keepDimmedId`, which goes on covering
   * another new tab) and, with `raise`, bring the new tab's view to the top, under the overlay
   * if one is open.
   */
  private endPendingShow(raise: boolean, keepDimmedId?: string) {
    const pending = this.pendingShow;
    if (!pending) return;
    this.pendingShow = null;
    clearTimeout(pending.timer);
    if (this.mainWindow && !this.mainWindow.isDestroyed()) this.mainWindow.contentView.removeChildView(pending.shield);
    if (this.mainWindow) refreshLinkHint(this.mainWindow);
    const coverWc = this.tabs.get(pending.coverId)?.view?.webContents;
    if (coverWc && pending.dimmed && pending.coverId !== keepDimmedId) undimPage(coverWc, 'cover');
    const view = this.tabs.get(pending.tabId)?.view;
    if (!raise || !view || !this.mainWindow || this.mainWindow.isDestroyed()) return;
    const content = this.mainWindow.contentView;
    if (this.uiView && content.children.includes(this.uiView)) this.placeUnder(view, this.uiView);
    else content.addChildView(view);
    this.syncTabVisibility();
    this.syncOverlayBlur();
  }

  public closeCurrentTab() {
    if (this.activeTabId) this.closeTabOrUnload(this.activeTabId);
  }

  /**
   * Close a tab as the user does (Cmd+W, the switcher's ×, Close Tab in the crash sheet, a popup's
   * window.close()): a pinned tab stays, unloaded at its pinned page (closePinnedTab); any other
   * closes. Extensions, agents and the archive close for real (closeTab).
   */
  public closeTabOrUnload(id: string, keepUi: boolean = false) {
    if (this.tabs.get(id)?.pinned) this.closePinnedTab(id, keepUi);
    else this.closeTab(id, keepUi);
  }

  /**
   * "Close" a pinned tab, as Arc does: its page closes, and the tab stays in its place, unloaded, at
   * the page it was pinned at, with its history gone. Cmd+Shift+T brings that history back into it
   * (reopenClosedTab). The active tab fades out over the next one in MRU order, as in closeTab, and
   * goes last in that order; the only tab left loads its pinned page again in place, and so does a
   * tab kept awake, behind the others.
   */
  private closePinnedTab(id: string, keepUi: boolean = false) {
    const tab = this.tabs.get(id);
    const pinned = tab?.pinned;
    if (!tab || !pinned) return;
    const wasActive = id === this.activeTabId;
    const others = this.switchHistory.filter(tid => tid !== id);

    pushClosed({
      kind: 'tab',
      id, url: tab.url, title: tab.title, favicon: tab.favicon,
      ...this.sessionHistory(tab),
      spaceId: this.space.id,
      openIndex: this.openOrder.indexOf(id),
      pinnedId: id,
    });

    const view = tab.view;
    // First, so initTabView's 'destroyed' handler leaves the tab alone.
    tab.view = undefined;
    tab.url = pinned.url;
    tab.title = pinned.title;
    tab.favicon = pinned.favicon;
    tab.navHistory = { entries: [pinned.url], currentIndex: 0 };
    tab.savedEntries = undefined;
    tab.lastSeenAt = Date.now();
    this.forgetLocations(id);
    this.switchHistory = [...others, id];

    // As in closeTab: a tab waiting under this one shows now; this one still waiting goes unseen.
    const unseen = this.pendingShow?.tabId === id;
    if (this.pendingShow?.coverId === id) this.endPendingShow(true);

    // A view whose page is already gone (window.close()) has no webContents left.
    const wc = view?.webContents;
    const fading = wasActive && !keepUi && !unseen && others.length > 0 && wc && this.mainWindow ? view : undefined;
    if (wc) this.frameWaiters.delete(wc);
    if (view && !fading) {
      try {
        (this.mainWindow ?? this.parkedIn)?.contentView.removeChildView(view);
      } catch (e) {}
      if (wc && !wc.isDestroyed()) wc.close();
    }

    if (wasActive && others.length > 0) {
      const next = this.tabs.get(others[0])?.view;
      const nextWc = next && !next.getVisible() ? next.webContents : undefined;
      this.switchToTab(others[0], keepUi);
      if (fading && this.mainWindow) fadeOutAndClose(this.mainWindow.contentView, fading, nextWc && this.whenFramed(nextWc, HIDDEN_TAB_MAX_WAIT_MS));
    } else if (wasActive) {
      this.switchToTab(id, keepUi);
    }
    if (tab.keepAwake && !tab.view) this.wakeInBackground(id);
    this.broadcastTabsUpdate();
    this.onStateChange();
  }

  /**
   * Move a tab to another tab set, shown in a window or not, with its page, which goes on running: its history,
   * scroll and script state stay (a WebContentsView moves to another window with addChildView;
   * tested on Electron 45.8). The tab keeps its id. Its opener stays behind, and the tabs it opened
   * count as opened by that opener, as when it closes. It becomes the target's active tab, in
   * front. This window shows the tab before it in MRU order, or closes if none is left.
   * `stay` (a tab row dropped on a space in the switcher, main.ts): an open switcher stays open,
   * this window opens browser://home rather than closing, and the target's window, if one shows
   * it, is not focused. False if there is nothing to move.
   */
  public moveTabTo(target: TabManager, id: string | null = this.activeTabId, stay = false): boolean {
    const tab = id ? this.tabs.get(id) : undefined;
    if (!id || !tab || target === this || target.mainWindow?.isDestroyed()) return false;
    const wasActive = id === this.activeTabId;
    const keepUi = stay && this.currentMode === 'tab-switcher';
    // Find, Go to Heading and the sign-in prompt hold the active tab's page.
    if (wasActive && this.currentMode !== 'hidden' && !keepUi) this.hideUi();
    // A tab it covers shows now (un-dimming it); one waiting itself goes unseen.
    if (this.pendingShow?.coverId === id) this.endPendingShow(true);
    else if (this.pendingShow?.tabId === id) this.endPendingShow(false);

    this.tabs.delete(id);
    let reparented = false;
    for (const t of this.tabs.values()) {
      if (t.openerId === id) { t.openerId = tab.openerId; reparented = true; }
    }
    tab.openerId = undefined;
    this.openOrder = this.openOrder.filter(tid => tid !== id);
    this.switchHistory = this.switchHistory.filter(tid => tid !== id);
    this.forgetLocations(id);
    if (wasActive) this.activeTabId = null;

    const wc = tab.view?.webContents;
    if (tab.view && wc && !wc.isDestroyed()) {
      tabOwners.set(wc, target);
      if (this.painted.has(wc)) target.painted.add(wc);
      this.tabFramed(wc);
      try {
        (this.mainWindow ?? this.parkedIn)?.contentView.removeChildView(tab.view);
      } catch (e) {}
      // Into a tab set no window shows, it stays where extensions saw it.
      if (target.mainWindow) moveTrackedTab(wc, target.mainWindow);
    }
    target.receiveTab(tab, !stay);

    if (!wasActive) {
      this.broadcastTabsUpdate();
      if (reparented) this.updateTitleBar();
    } else if (this.switchHistory.length > 0) {
      this.switchToTab(this.switchHistory[0], keepUi);
      if (keepUi) this.broadcastTabsUpdate();
    } else if (stay) {
      this.broadcastTabsUpdate();
      this.showHome();
    } else {
      this.mainWindow?.close();
    }
    this.onStateChange();
    return true;
  }

  /**
   * A tab moved here from another window or tab set (moveTabTo): last in open order, in front.
   * Into a tab set no window shows, it is in front once one does (attachTo); meanwhile a sleeping
   * page stays asleep, and a running one is hidden or parked (syncTabVisibility).
   */
  private receiveTab(tab: TabData, focus = true) {
    this.tabs.set(tab.id, tab);
    this.openOrder.push(tab.id);
    this.sortPinnedFirst();
    if (!this.mainWindow) {
      this.activeTabId = tab.id;
      this.switchHistory = [tab.id, ...this.switchHistory.filter(tid => tid !== tab.id)];
      this.recordLocation();
      this.syncTabVisibility();
    } else {
      if (tab.view) {
        // On top for now: switchToTab puts it in its place.
        this.mainWindow.contentView.addChildView(tab.view);
        this.updateBounds();
      }
      this.switchToTab(tab.id);
      if (focus) this.mainWindow.focus();
    }
    this.broadcastTabsUpdate();
    this.onStateChange();
  }

  /**
   * Close any tab. State is updated before the view is destroyed, so the
   * extensions library's 'destroyed' → removeTab echo finds nothing to close.
   * @param keepUi If the active tab is closed, switch to the next one without hiding the overlay.
   * @param remember Offer it to Cmd+Shift+T (closedTabs.ts); not when it goes to the archive.
   */
  public closeTab(id: string, keepUi: boolean = false, remember: boolean = true) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const wasActive = id === this.activeTabId;

    // While the view still lives: its history with page state (scroll, forms), as the session keeps it.
    if (remember) pushClosed({
      kind: 'tab',
      id, url: tab.url, title: tab.title, openerId: tab.openerId, favicon: tab.favicon,
      ...this.sessionHistory(tab),
      spaceId: this.space.id,
      openIndex: this.openOrder.indexOf(id),
    });

    this.tabs.delete(id);
    // Tabs it opened now count as opened by its opener, as in Chrome.
    let reparented = false;
    for (const t of this.tabs.values()) {
      if (t.openerId === id) { t.openerId = tab.openerId; reparented = true; }
    }
    this.openOrder = this.openOrder.filter(tid => tid !== id);
    this.switchHistory = this.switchHistory.filter(tid => tid !== id);
    this.forgetLocations(id);
    if (wasActive) this.activeTabId = null;

    // A new tab waiting under this one shows now; one still waiting itself goes unseen, without
    // the fade (pendingShow).
    const unseen = this.pendingShow?.tabId === id;
    if (this.pendingShow?.coverId === id) this.endPendingShow(true);

    // The active tab fades out over the one that takes its place (tabCloseFade.ts), unless the
    // overlay stays on top; any other tab goes at once.
    // A view whose page is already gone (window.close(), see initTabView) has no webContents left.
    const fading = wasActive && !keepUi && !unseen && this.switchHistory.length > 0 && tab.view?.webContents && this.mainWindow ? tab.view : undefined;
    if (tab.view && !fading) {
      try {
        (this.mainWindow ?? this.parkedIn)?.contentView.removeChildView(tab.view);
      } catch (e) {}
      const wc = tab.view.webContents;
      if (wc && !wc.isDestroyed()) wc.close();
    }

    if (!wasActive) {
      this.broadcastTabsUpdate();
      // The active tab may have lost the opener its back button returns to.
      if (reparented) this.updateTitleBar();
    } else if (this.switchHistory.length > 0) {
      // Switch to previous tab in MRU history. One that was hidden has drawn nothing yet: the
      // closing page starts to fade once it has (whenFramed).
      const next = this.tabs.get(this.switchHistory[0])?.view;
      const nextWc = next && !next.getVisible() ? next.webContents : undefined;
      this.switchToTab(this.switchHistory[0], keepUi);
      if (fading && this.mainWindow) fadeOutAndClose(this.mainWindow.contentView, fading, nextWc && this.whenFramed(nextWc, HIDDEN_TAB_MAX_WAIT_MS));
      if (keepUi) this.broadcastTabsUpdate();
    } else {
      // No tabs left
      const settings = this.getSettings();
      if (settings.closeWindowWithLastTab && this.mainWindow) {
        this.mainWindow.close();
      } else {
        this.broadcastTabsUpdate();
        this.showHome();
      }
    }
    this.onStateChange();
  }

  /**
   * Bring back the most recently closed tab (Cmd+Shift+T) and switch to it: its back/forward
   * history and scroll position are restored by initTabView, as for a tab from the session. In the
   * window it was closed in, in this run, it returns to its place; it keeps its opener if that is
   * open in this window. A closed window opens again as a window (main.ts). False with nothing closed.
   */
  public reopenClosedTab(): boolean {
    const closed = popClosed();
    if (!closed) return false;
    if (closed.kind === 'window') {
      reopenClosedWindow(closed);
      return true;
    }
    if (closed.kind === 'space') {
      reopenClosedSpace(closed, this.window());
      return true;
    }
    const sameSpace = closed.spaceId === this.space.id;
    const entries = closed.navHistory?.entries.length ? closed.navHistory.entries : [closed.url];
    const currentIndex = Math.min(Math.max(closed.navHistory?.currentIndex ?? 0, 0), entries.length - 1);

    // A pinned tab's page (closePinnedTab) goes back into that tab, while it is still pinned and
    // unloaded; otherwise it opens as a tab of its own.
    const pinnedTab = closed.pinnedId ? this.tabs.get(closed.pinnedId) : undefined;
    if (pinnedTab?.pinned && !pinnedTab.view) {
      Object.assign(pinnedTab, {
        url: closed.url,
        title: closed.title,
        favicon: closed.favicon,
        navHistory: { entries, currentIndex },
        savedEntries: closed.navEntries,
      });
      this.switchToTab(pinnedTab.id);
      this.broadcastTabsUpdate();
      this.onStateChange();
      return true;
    }

    if (this.isInternalUrl(closed.url)) {
      this.openInternalPage(closed.url);
      return true;
    }

    const id = newTabId();
    this.tabs.set(id, {
      id,
      url: closed.url,
      title: closed.title,
      favicon: closed.favicon,
      navHistory: { entries, currentIndex },
      savedEntries: closed.navEntries,
      openerId: closed.openerId && this.tabs.has(closed.openerId) ? closed.openerId : undefined,
    });

    if (sameSpace && closed.openIndex >= 0) {
      this.openOrder.splice(Math.min(closed.openIndex, this.openOrder.length), 0, id);
    } else {
      this.openOrder.push(id);
    }
    this.sortPinnedFirst();
    this.switchToTab(id);
    this.broadcastTabsUpdate();
    this.onStateChange();
    return true;
  }

  /**
   * Close a tab not on screen into the archive (tabLifecycle.ts, tabArchive.ts), with its history
   * and page state, as the session keeps them. Not offered to Cmd+Shift+T: Cmd+P finds it.
   */
  public archiveTab(id: string): boolean {
    const tab = this.tabs.get(id);
    if (!tab || tab.pinned || tab.keepAwake || id === this.activeTabId || id === this.frontTabId() || id === this.pendingShow?.tabId) return false;
    if (tab.view?.getVisible()) return false;
    storeArchivedTab({
      url: tab.url,
      title: tab.title,
      favicon: tab.favicon,
      lastSeenAt: tab.lastSeenAt ?? Date.now(),
      ...this.sessionHistory(tab),
    });
    this.closeTab(id, false, false);
    return true;
  }

  /** Open an archived tab again (tabArchive.ts), at the end, where it was in its history and page. */
  public restoreArchivedTab(archived: ArchivedTab) {
    if (this.isInternalUrl(archived.url)) {
      this.openInternalPage(archived.url);
      return;
    }
    const id = newTabId();
    const entries = archived.navHistory?.entries.length ? archived.navHistory.entries : [archived.url];
    const currentIndex = Math.min(Math.max(archived.navHistory?.currentIndex ?? 0, 0), entries.length - 1);
    this.tabs.set(id, {
      id,
      url: archived.url,
      title: archived.title,
      favicon: archived.favicon,
      navHistory: { entries, currentIndex },
      savedEntries: archived.navEntries,
    });
    this.openOrder.push(id);
    this.switchToTab(id);
    this.broadcastTabsUpdate();
    this.onStateChange();
  }

  public showOmnibar(intent: OmnibarIntent = 'new-tab') {
      this.omnibarIntent = intent;
      this.setUiMode('omnibar', intent);
  }

  /**
   * @param query Text to open with. A leading `>`, `@`, `#` or `?` turns the switcher's
   *              box into another list (commands, headings, history, help): see QuickOpen.
   * @param heldKeys The modifiers (KeyboardEvent.key) still down from the hotkey that opened it, ['Meta']
   *                 after ⌘P: held on, the rows show their numbers. No key event says so.
   */
  public showTabSwitcher(intent: 'search' | 'navigate' = 'search', query: string = '', heldKeys: string[] = []) {
      if (this.tabs.size === 0 && !query) return;
      // 'search' (Cmd+E) shows tabs in open order; 'navigate' (Ctrl+Tab) shows MRU order
      this.tabsOrder = intent === 'search' ? 'open' : 'mru';
      this.broadcastTabsUpdate();
      this.setUiMode('tab-switcher', intent, query, heldKeys);
  }

  /** Tab ids in open order, without ids of tabs that are gone. */
  private orderedTabIds(): string[] {
      return this.openOrder.filter(id => this.tabs.has(id));
  }

  /**
   * ⌘1 – ⌘8 switch to the nth tab in open order (pinned ones first), ⌘9 to the last, as in Chrome.
   * False if there is no such tab.
   */
  public selectTabByNumber(n: number): boolean {
      const ids = this.orderedTabIds();
      const id = n === 9 ? ids[ids.length - 1] : ids[n - 1];
      if (!id) return false;
      this.switchToTab(id);
      return true;
  }

  public handleTabNavigate(direction: 'next' | 'prev') {
      if (this.currentMode === 'tab-switcher') {
          this.uiView?.webContents.send('tab-switcher-action', direction);
      } else {
          this.showTabSwitcher('navigate');
      }
  }
  
  public showHistory() {
      this.setUiMode('history');
  }

  public showExtensions() {
      this.setUiMode('extensions');
  }

  public showTaskManager() {
      this.setUiMode('tasks');
  }

  /* ────── Find in page (engine in findInPage.ts) ────── */

  private activeWebContents(): Electron.WebContents | undefined {
    const wc = this.activeTabId ? this.tabs.get(this.activeTabId)?.view?.webContents : undefined;
    return wc && !wc.isDestroyed() ? wc : undefined;
  }

  public showFind() {
      if (!this.activeWebContents()) return;
      this.setUiMode('find');
  }

  public async findQuery(query: string, opts: FindOptions): Promise<FindResult> {
    const wc = this.activeWebContents();
    if (this.currentMode !== 'find' || !wc) return EMPTY_FIND_RESULT;
    this.findTarget = wc;
    return findInPage(wc, query, opts);
  }

  public async findStep(direction: 1 | -1): Promise<FindResult> {
    const wc = this.activeWebContents();
    if (this.currentMode !== 'find' || !wc || wc !== this.findTarget) return EMPTY_FIND_RESULT;
    return findStep(wc, direction);
  }

  /** Cmd+Enter: close the find bar and click the active match with a trusted mouse click. */
  public async findActivate() {
    const wc = this.activeWebContents();
    if (this.currentMode !== 'find' || !wc || wc !== this.findTarget) return;
    this.findTarget = null; // the engine ends the session itself, no clear on hide
    const point = await prepareFindClick(wc);
    this.hideUi();
    if (point && !wc.isDestroyed()) sendClick(wc, point);
  }

  /** Remove highlights. On a plain close, leave the active match selected (and its link focused), as Chrome does. */
  private endFind(keepSelection: boolean) {
    const wc = this.findTarget;
    this.findTarget = null;
    if (!wc || wc.isDestroyed()) return;
    void clearFind(wc, keepSelection && wc === this.activeWebContents());
  }

  /* ────── Go to Heading (engine in pageOutline.ts) ────── */

  /** Start a session in the active tab and list its headings. */
  public async outlineList(): Promise<OutlineResult> {
    const wc = this.activeWebContents();
    if (this.currentMode !== 'tab-switcher' || !wc) return EMPTY_OUTLINE;
    this.outlineTarget = wc;
    return listOutline(wc);
  }

  /** The selection moved: scroll the page to that heading. */
  public outlinePreview(index: number) {
    const wc = this.outlineTarget;
    if (wc && !wc.isDestroyed() && wc === this.activeWebContents()) void previewOutline(wc, index);
  }

  /** Go to the heading and close the list; with `copyLink`, also copy the heading's URL. */
  public async outlineAccept(index: number, copyLink: boolean) {
    const wc = this.outlineTarget;
    this.outlineTarget = null; // ended here, so hiding the list does not scroll back
    this.hideUi();
    if (!wc || wc.isDestroyed() || wc !== this.activeWebContents()) return;
    const link = await commitOutline(wc, index, copyLink);
    if (link) {
      clipboard.writeText(link).then(
        () => this.showToast('Link to heading copied', link),
        (err) => console.error('[outline] copy failed:', err),
      );
    }
  }

  /** End the session without choosing a heading: the page scrolls back. */
  public outlineCancel() {
    const wc = this.outlineTarget;
    this.outlineTarget = null;
    if (wc && !wc.isDestroyed()) void cancelOutline(wc);
  }

  /** URL and title of the active tab, for the copy commands. */
  public activeTabInfo(): { url: string; title: string } | undefined {
    const tab = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
    return tab ? { url: tab.url, title: tab.title } : undefined;
  }

  /** Returns whether the active tab is muted now; undefined without one. */
  public toggleActiveTabMute(): boolean | undefined {
    if (!this.activeTabId) return undefined;
    this.toggleTabMute(this.activeTabId);
    return !!this.tabs.get(this.activeTabId)?.muted;
  }

  /**
   * Open an internal browser:// page as a tab (reuse existing if found).
   * @param openerId A page the new tab is about: it goes right after it, and back returns there (backClosesTab).
   */
  private openInternalPage(url: string, openerId?: string): string {
    // Find existing tab with this URL
    for (const [id, tab] of this.tabs.entries()) {
      if (tab.url === url) {
        this.switchToTab(id);
        return id;
      }
    }
    // Create new tab
    const id = newTabId();
    this.tabs.set(id, { id, url, title: internalPageTitle(url), navHistory: { entries: [url], currentIndex: 0 }, openerId });
    const openerIndex = openerId ? this.openOrder.indexOf(openerId) : -1;
    if (openerIndex >= 0) this.openOrder.splice(openerIndex + 1, 0, id);
    else this.openOrder.push(id);
    // Opened from a pinned tab: first after the Pinned section.
    this.sortPinnedFirst();
    this.switchToTab(id);
    this.broadcastTabsUpdate();
    this.onStateChange();
    return id;
  }

  public showHome() {
      this.openInternalPage(`${BROWSER_SCHEME}://home`);
  }

  public showSettings() {
      this.openInternalPage(`${BROWSER_SCHEME}://settings`);
  }

  /** browser://site-settings of the site of a tab, the active one by default, after that tab. False when its page has none (a browser:// page). */
  public openSiteSettings(id: string | null = this.activeTabId): boolean {
      const tab = id ? this.tabs.get(id) : undefined;
      const origin = tab && settingsOrigin(tab.url);
      if (!tab || !origin) return false;
      this.openInternalPage(siteSettingsUrl(origin), tab.id);
      return true;
  }

  public showDownloads() {
      this.openInternalPage(`${BROWSER_SCHEME}://downloads`);
  }

  public hideUi() {
      if (this.tabs.size === 0) {
          this.showHome();
          return;
      }
      this.setUiMode('hidden');
      // The sign-in prompt of the page in front took the overlay's place (authMode).
      if (this.currentMode !== 'hidden') return;
      if (this.activeTabId) {
          this.tabs.get(this.activeTabId)?.view?.webContents.focus();
      } else {
          this.mainWindow?.focus();
      }
  }

  /**
   * The sign-in prompt in setUiMode: leaving it any way but Sign In cancels the page's requests
   * (httpAuth.ts), and the overlay closing shows the prompt the active tab's page has waiting.
   */
  private authMode(mode: UiMode): UiMode {
      if (this.currentMode === 'auth' && mode !== 'auth' && this.authTarget) cancelAuth(this.authTarget);
      const wc = this.activeWebContents();
      const waiting = !!wc && !!nextAuthRequest(wc);
      if (mode === 'hidden' && waiting) mode = 'auth';
      if (mode === 'auth' && !waiting) mode = 'hidden';
      this.authTarget = mode === 'auth' ? wc! : null;
      return mode;
  }

  /** Sign In in the prompt: answers the page, then shows its next request or closes the overlay. */
  public authSubmit(username: string, password: string) {
      const wc = this.authTarget;
      if (this.currentMode !== 'auth' || !wc || wc.isDestroyed()) return;
      answerAuth(wc, username, password);
      if (nextAuthRequest(wc)) this.setUiMode('auth');
      else this.hideUi();
  }

  private setUiMode(mode: UiMode, intent?: string, query?: string, heldKeys: string[] = []) {
      const win = this.mainWindow;
      const ui = this.uiView;
      if (!win || !ui || win.isDestroyed()) return;

      mode = this.authMode(mode);
      if (this.currentMode === 'find' && mode !== 'find') this.endFind(mode === 'hidden');
      if (this.outlineTarget && mode !== 'tab-switcher') this.outlineCancel();
      this.currentMode = mode;
      this.syncOverlayBlur();
      refreshLinkHint(win);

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
          payload = { intent, query: query ?? '', heldKeys };
      } else if (mode === 'auth') {
          payload = this.authTarget ? nextAuthRequest(this.authTarget) : undefined;
      }

      if (mode !== 'hidden') this.sendPageFrame(true);
      ui.webContents.send('update-ui-mode', mode, payload);
      
      try {
          win.contentView.removeChildView(ui);
      } catch(e) {}

      if (mode !== 'hidden') {
          win.contentView.addChildView(ui);
          ui.setBounds(this.viewBounds());
          win.setIgnoreMouseEvents(false);
          ui.webContents.focus();
      } else {
          win.setIgnoreMouseEvents(false);
      }
  }

  /** Send to every browser:// tab with a view; they run the renderer with preload-ui. */
  public sendToInternalPages(channel: string, ...args: unknown[]) {
      for (const tab of this.tabs.values()) {
          if (tab.view && this.isInternalUrl(tab.url)) tab.view.webContents.send(channel, ...args);
      }
  }

  /** Send the tab list to the switcher, in the order it was last opened with (see showTabSwitcher). */
  public broadcastTabsUpdate() {
      // While the window closes (⌘Q too), destroyed views read webContents undefined.
      const ui = this.uiView;
      if (!ui?.webContents || ui.webContents.isDestroyed()) return;
      const ids = this.tabsOrder === 'open' ? this.openOrder : this.switchHistory;
      const ordered = this.orderedTabIds();
      const simplifiedTabs: TabInfo[] = ids
          .filter(id => this.tabs.has(id))
          .map(id => {
              const t = this.tabs.get(id)!;
              const wc = t.view?.webContents && !t.view.webContents.isDestroyed() ? t.view.webContents : undefined;
              // Its ⌘ number, as selectTabByNumber counts
              const place = ordered.indexOf(id);
              const number = place < 8 ? place + 1 : place === ordered.length - 1 ? 9 : undefined;
              return {
                  id: t.id,
                  title: t.title,
                  url: t.url,
                  audible: wc?.isCurrentlyAudible() ?? false,
                  muted: t.muted === true,
                  agent: wc ? agentTabState(wc) : undefined,
                  favicon: t.favicon,
                  asleep: !t.view,
                  pinned: !!t.pinned,
                  keepAwake: !!t.keepAwake,
                  active: t.id === this.activeTabId,
                  number,
              };
          });
      ui.webContents.send('update-tabs', simplifiedTabs);
  }

  /** Mute or unmute a tab (also one whose view is not created yet: applied in initTabView). */
  public toggleTabMute(id: string) {
      const tab = this.tabs.get(id);
      if (!tab) return;
      tab.muted = !tab.muted;
      if (tab.view && !tab.view.webContents.isDestroyed()) tab.view.webContents.setAudioMuted(tab.muted);
      this.broadcastTabsUpdate();
  }

  /* ────── Pinned and kept-awake tabs ────── */

  /** Pinned tabs first in openOrder, each part in its own order. Call after adding to openOrder. */
  private sortPinnedFirst() {
    const pinned = this.openOrder.filter(id => this.tabs.get(id)?.pinned);
    if (pinned.length) this.openOrder = [...pinned, ...this.openOrder.filter(id => !this.tabs.get(id)?.pinned)];
  }

  /** Pin the tab at the page it is on, or unpin it. */
  private applyPin(tab: TabData, pin: boolean) {
    if (!!tab.pinned === pin) return;
    tab.pinned = pin ? { url: tab.url, title: tab.title, favicon: tab.favicon } : undefined;
    // Back no longer closes it (backClosesTab).
    if (pin) tab.openerId = undefined;
  }

  /** Pin or unpin a tab: it goes last among the pinned tabs, or first after them. */
  public setPinned(id: string, pin: boolean) {
    const tab = this.tabs.get(id);
    if (!tab || !!tab.pinned === pin) return;
    this.moveTab(id, null, pin, true);
  }

  /**
   * Move a tab in openOrder (the switcher's drag and Alt+↑/↓): before `beforeId`, or, when that is
   * null or not in the same section, last in its section. `pinned` pins or unpins it on the way,
   * as dragging across the Pinned section does in Arc. `toEdge` puts it next to the other section
   * instead: first after the pinned tabs, or last among them.
   */
  public moveTab(id: string, beforeId: string | null, pinned: boolean, toEdge: boolean = false) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    this.applyPin(tab, pinned);
    const rest = this.openOrder.filter(tid => tid !== id);
    const firstUnpinned = rest.findIndex(tid => !this.tabs.get(tid)?.pinned);
    const sectionEnd = pinned && firstUnpinned !== -1 ? firstUnpinned : rest.length;
    const before = beforeId && !!this.tabs.get(beforeId)?.pinned === pinned ? rest.indexOf(beforeId) : -1;
    const at = toEdge && firstUnpinned !== -1 ? firstUnpinned : before !== -1 ? before : sectionEnd;
    rest.splice(at, 0, id);
    this.openOrder = rest;
    this.sortPinnedFirst();
    if (id === this.activeTabId) this.updateTitleBar();
    this.broadcastTabsUpdate();
    this.onStateChange();
  }

  /**
   * Keep a tab awake, or let it sleep again. Kept awake, it runs as the tab in front does: its view
   * stays visible (syncTabVisibility) and its page focused (tabKeepAwake.ts), its media start in the
   * background (isKeptAwakeWebContents), and tabLifecycle.ts never freezes, sleeps or archives it
   * (lifecycleCandidates). A tab asleep loads at once, behind the others.
   */
  public setKeepAwake(id: string, on: boolean) {
    const tab = this.tabs.get(id);
    if (!tab || !!tab.keepAwake === on) return;
    tab.keepAwake = on || undefined;
    const wc = tab.view?.webContents;
    if (wc && !wc.isDestroyed()) keepPageFocused(wc, on);
    if (on && !tab.view) this.wakeInBackground(id);
    this.syncTabVisibility();
    this.broadcastTabsUpdate();
    this.onStateChange();
  }

  /**
   * Commands `tab.togglePin` / `tab.toggleKeepAwake`: the switcher's selected row while it is open, else the active tab.
   * Returns the active tab's new state; undefined when the switcher's row, which shows it, took the command, or without a tab.
   */
  public toggleTabFlag(flag: 'pin' | 'keep-awake'): boolean | undefined {
    if (this.currentMode === 'tab-switcher') {
      this.uiView?.webContents.send('tab-switcher-action', flag === 'pin' ? 'toggle-pin' : 'toggle-keep-awake');
      return undefined;
    }
    const tab = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
    if (!tab) return undefined;
    if (flag === 'pin') this.setPinned(tab.id, !tab.pinned);
    else this.setKeepAwake(tab.id, !tab.keepAwake);
    return flag === 'pin' ? !!tab.pinned : !!tab.keepAwake;
  }

  /**
   * Load a tab's page behind every other view: a tab kept awake shows (syncTabVisibility), but
   * under the tab in front and the overlay. initTabView adds its view on top.
   */
  private wakeInBackground(id: string) {
    this.initTabView(id);
    const view = this.tabs.get(id)?.view;
    if (view) this.mainWindow?.contentView.addChildView(view, 0);
  }

  /**
   * Bring the active tab to the front, loading its page if it sleeps; a tab set with no tabs opens
   * browser://home. Then the tabs kept awake load. main.ts calls it when a window shows the tab set:
   * once the window's overlay has loaded, and after attachTo. `keepUi`: an open switcher stays.
   */
  public showActiveTab(keepUi = false) {
    const id = this.activeTabId ?? this.switchHistory[0];
    if (id) this.switchToTab(id, keepUi);
    else if (this.tabs.size === 0) this.showHome();
    this.wakeKeptAwakeTabs();
  }

  /** Load the pages of the tabs kept awake that the session restored. main.ts calls it once the window shows its tab. */
  public wakeKeptAwakeTabs() {
    for (const [id, tab] of this.tabs) {
      if (tab.keepAwake && !tab.view) this.wakeInBackground(id);
    }
  }

  /** Whether `wc` is the page of a tab kept awake: its media start in the background (src/preload/backgroundMedia.ts). */
  public isKeptAwakeWebContents(wc: Electron.WebContents): boolean {
    for (const tab of this.tabs.values()) {
      if (tab.keepAwake && tab.view?.webContents === wc) return true;
    }
    return false;
  }

  public getTabsCount() {
    return this.tabs.size;
  }

  /** How many tabs, and the active tab's title, address and icon: the space's icon in the switcher's row (spaces.ts). */
  public summary(): { tabCount: number; title?: string; url?: string; favicon?: string } {
    const t = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
    return { tabCount: this.tabs.size, title: t?.title, url: t?.url, favicon: t?.favicon };
  }

  /** The tabs in open order, for ⌘P's search across spaces (spaces.ts). */
  public tabList(): Array<{ id: string; title: string; url: string; favicon?: string; asleep: boolean }> {
    return this.openOrder.flatMap(id => {
      const t = this.tabs.get(id);
      return t ? [{ id, title: t.title, url: t.url, favicon: t.favicon, asleep: !t.view }] : [];
    });
  }

  public hasTab(id: string): boolean {
    return this.tabs.has(id);
  }

  /** Each tab's address, in open order: cheaper than getState, which reads every page's history. */
  public tabUrls(): string[] {
    return this.openOrder.flatMap(id => this.tabs.get(id)?.url ?? []);
  }

  /** Whether `wc` is the active tab's page: a background tab's media waits (src/preload/backgroundMedia.ts). */
  public isActiveTabWebContents(wc: Electron.WebContents): boolean {
    return !!this.mainWindow && this.activeWebContents() === wc;
  }

  /** Returns true if the given webContents ID belongs to one of this manager's tab views. */
  public hasTabWebContents(webContentsId: number): boolean {
    for (const tab of this.tabs.values()) {
      if (tab.view?.webContents?.id === webContentsId) return true;
    }
    return false;
  }

  /**
   * Back for the tab identified by its webContents ID: in its history, or by closing it (see
   * backClosesTab). Returns the webContents that shows the result, or null if nothing happened.
   */
  public goBackByWebContentsId(wcId: number): Electron.WebContents | null {
    const id = this.findTabIdByWebContentsId(wcId);
    const tab = id ? this.tabs.get(id) : undefined;
    if (this.backClosesTab(tab)) return this.closeToOpener(tab!);
    const history = this.liveHistory(tab);
    if (!history?.canGoBack()) return null;
    history.goBack();
    return tab!.view!.webContents;
  }

  /** Navigate forward for the tab identified by its webContents ID. Returns true if navigation was triggered. */
  public goForwardByWebContentsId(wcId: number): boolean {
    const history = this.historyByWebContentsId(wcId);
    if (!history?.canGoForward()) return false;
    history.goForward();
    return true;
  }

  /** Check whether the tab identified by its webContents ID can go back / forward, and whether back closes it. */
  public canNavigateByWebContentsId(wcId: number): { canGoBack: boolean; canGoForward: boolean; backClosesTab: boolean } {
    const id = this.findTabIdByWebContentsId(wcId);
    const tab = id ? this.tabs.get(id) : undefined;
    const history = this.liveHistory(tab);
    const backClosesTab = this.backClosesTab(tab);
    return { canGoBack: backClosesTab || !!history?.canGoBack(), canGoForward: !!history?.canGoForward(), backClosesTab };
  }

  private historyByWebContentsId(wcId: number): Electron.NavigationHistory | undefined {
    const id = this.findTabIdByWebContentsId(wcId);
    return this.liveHistory(id ? this.tabs.get(id) : undefined);
  }

  private findTabIdByWebContentsId(wcId: number): string | undefined {
    for (const [id, tab] of this.tabs.entries()) {
      if (tab.view?.webContents?.id === wcId) return id;
    }
    return undefined;
  }

  /** chrome.tabs.create: open a tab and return its (already created) webContents. */
  public openTabForExtension(url: string, active: boolean): Electron.WebContents | undefined {
    const id = this.isInternalUrl(url) || active ? this.openTab(url, true) : this.openTabInBackground(url);
    return this.tabs.get(id)?.view?.webContents;
  }

  /** On the window's 'closed': the overlay's page and every tab's. windowClosing keeps their 'destroyed' handlers from closing tabs. */
  private closePages() {
    const pages = [this.uiView?.webContents, ...[...this.tabs.values()].map(t => t.view?.webContents)];
    for (const wc of pages) if (wc && !wc.isDestroyed()) wc.close();
  }

  /* ────── Agents (agentAccess.ts) ────── */

  /** For the task manager (tasks.ts): the window's own pages, and every tab with a view, in open order. */
  public taskPages(): TaskPages {
    const tabs: TaskPages['tabs'] = [];
    for (const id of this.openOrder) {
      const t = this.tabs.get(id);
      const wc = t?.view?.webContents;
      if (t && wc && !wc.isDestroyed()) tabs.push({ id, title: t.title, url: t.url, favicon: t.favicon, webContents: wc });
    }
    // A tab set no window shows has its tabs only.
    if (!this.mainWindow || !this.uiView) return { titleBars: [], tabs, activeTabId: this.activeTabId };
    // The window's own webContents, and the auto-hiding strip's while there is one
    const strip = titleBarContents(this.mainWindow);
    const titleBars = [this.mainWindow.webContents, ...(strip && strip !== this.mainWindow.webContents ? [strip] : [])];
    return {
      overlay: this.uiView.webContents,
      titleBars,
      notices: toastContents(this.mainWindow),
      linkHint: linkHintContents(this.mainWindow),
      tabs,
      activeTabId: this.activeTabId,
    };
  }

  /** Web tabs with a live view, in open order. browser:// pages are never offered to agents. */
  public agentTabs(): AgentTab[] {
    const tabs: AgentTab[] = [];
    for (const id of this.openOrder) {
      const t = this.tabs.get(id);
      const wc = t?.view?.webContents;
      if (!t || !wc || wc.isDestroyed() || this.isInternalUrl(t.url)) continue;
      tabs.push({ webContents: wc, title: t.title, url: wc.getURL() || t.url, active: !!this.mainWindow && id === this.activeTabId });
    }
    return tabs;
  }

  /** Sharing changed: redraw the title bar's agent mark and the switcher's; a shared tab renders (syncTabVisibility). */
  public refreshAgentState() {
    this.syncTabVisibility();
    this.updateTitleBar();
    this.broadcastTabsUpdate();
  }

  /** chrome.tabs.update({ active: true }) */
  public switchToTabByWebContentsId(wcId: number) {
    const id = this.findTabIdByWebContentsId(wcId);
    if (id && id !== this.activeTabId) this.switchToTab(id);
  }

  /** chrome.tabs.remove, and the library noticing a destroyed tab. */
  public closeTabByWebContentsId(wcId: number) {
    const id = this.findTabIdByWebContentsId(wcId);
    if (id) this.closeTab(id);
  }

  /** A notice at the bottom of the window (toast.ts), for an action the window does not show otherwise. */
  public showToast(text: string, detail?: string) {
    const win = this.mainWindow;
    if (!win || win.isDestroyed()) return;
    showToast(win, { text, detail }, () => {
      if (!win.isDestroyed() && win.isFocused()) windowSpace.get(win)?.focusFront();
    });
  }

  /** Send a message to the UI view of this window. */
  public sendToUi(channel: string, ...args: any[]) {
    if (this.mainWindow && this.uiView && !this.mainWindow.isDestroyed()) {
      this.uiView.webContents.send(channel, ...args);
    }
  }

  public getState(): TabManagerState {
    return {
      tabs: Array.from(this.tabs.values()).map(t => ({
        id: t.id,
        url: t.url,
        title: t.title,
        openerId: t.openerId,
        favicon: t.favicon,
        lastSeenAt: t.view?.getVisible() ? Date.now() : t.lastSeenAt,
        pinned: t.pinned,
        keepAwake: t.keepAwake,
        ...this.sessionHistory(t),
      })),
      openOrder: [...this.openOrder],
      switchHistory: [...this.switchHistory],
      activeTabId: this.activeTabId
    };
  }

  /**
   * A tab's history for the session: while its view lives, Chromium's entries with page state
   * (scroll position, form values); otherwise what the tab was restored with.
   */
  private sessionHistory(t: TabData): Pick<TabManagerState['tabs'][number], 'navHistory' | 'navEntries'> {
    const history = this.isInternalUrl(t.url) ? undefined : this.liveHistory(t);
    const entries = history?.getAllEntries() ?? [];
    if (history && entries.length) {
      return {
        navHistory: { entries: entries.map((e) => e.url), currentIndex: Math.max(history.getActiveIndex(), 0) },
        navEntries: entries,
      };
    }
    return {
      navHistory: { entries: [...t.navHistory.entries], currentIndex: t.navHistory.currentIndex },
      navEntries: t.savedEntries,
    };
  }

  /** Apply zoom factor to all existing tab views */
  public setAllTabsZoom(zoomFactor: number) {
    for (const tab of this.tabs.values()) {
      if (tab.view && !tab.view.webContents.isDestroyed()) {
        tab.view.webContents.setZoomFactor(zoomFactor);
      }
    }
  }
}
