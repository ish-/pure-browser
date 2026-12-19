import { BrowserWindow, WebContentsView, screen, session } from 'electron';
import { localizer } from './extensionLocale';
import { pageColor } from './pageColor';
import { POPUP_TITLE_BAR_PAGE_URL } from './popupTitleBarPage';
import { TITLE_BAR_HEIGHT } from './titleBarPage';
import { onTitleBarColorChange, titleBarColor, titleBarInset } from './windowControls';

/**
 * Extension action popups as small windows of their own, draggable by their
 * title bar, closed with Cmd/Ctrl+W (see the 'Close Tab' menu item in main.ts),
 * the close button or the page's window.close().
 *
 * The title bar is the browser windows' strip, not the native one: the window
 * is frameless, its own webContents shows popupTitleBarPage.ts (traffic lights
 * on macOS, the extension's icon and name, the `titleBarColor` colours) and the
 * extension's page is a WebContentsView below it.
 *
 * electron-chrome-extensions creates its own frameless, unmovable popup that
 * closes on blur. extensions.ts destroys that one as soon as it is created and
 * opens the same URL here instead. Unlike a Chrome popup, this window stays
 * open when it loses focus.
 */

/** The element the popup belongs to, relative to the parent's content area. */
export interface PopupAnchorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Chrome's popup size limits. */
const BOUNDS = { minWidth: 25, minHeight: 25, maxWidth: 800, maxHeight: 600 };
const ANCHOR_GAP = 5;
/** Size used until the page reports its preferred size. */
const INITIAL = { width: 360, height: 480 };

const openPopups = new Map<string, BrowserWindow>();

const clamp = (value: number, min: number, max: number) => Math.round(Math.min(max, Math.max(min, value)));

/** The extension's open popup window, if any. */
export function extensionPopupWindow(extensionId: string): BrowserWindow | undefined {
  const win = openPopups.get(extensionId);
  return win && !win.isDestroyed() ? win : undefined;
}

/** Close an extension's popup window, if open: before the extension is unloaded, its page would die in it. */
export function closeExtensionPopup(extensionId: string) {
  const win = openPopups.get(extensionId);
  if (win && !win.isDestroyed()) win.close();
}

export function openExtensionPopup(opts: {
  parent: BrowserWindow;
  extensionId: string;
  url: string;
  anchorRect?: PopupAnchorRect;
  /** Same meaning as for <browser-action-list>: 'right' = grow rightwards from the anchor. */
  alignment?: string;
}): BrowserWindow {
  // One window per extension: activating it again brings it forward.
  const existing = openPopups.get(opts.extensionId);
  if (existing && !existing.isDestroyed()) {
    existing.show();
    existing.focus();
    return existing;
  }

  const win = new BrowserWindow({
    parent: opts.parent,
    show: false,
    frame: false,
    width: INITIAL.width,
    height: TITLE_BAR_HEIGHT + INITIAL.height,
    resizable: false, // the page decides its size
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: '#ffffff',
    webPreferences: {
      session: session.defaultSession, // crx:// serves the icon in the strip
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // Frameless, as the browser windows are (windowControls.ts): the traffic lights go over the strip.
  if (process.platform === 'darwin') win.setWindowButtonVisibility(true);

  const view = new WebContentsView({
    webPreferences: {
      session: session.defaultSession,
      sandbox: true, // required by the extension API preload
      contextIsolation: true,
      nodeIntegration: false,
      enablePreferredSizeMode: true,
    },
  });
  view.setBackgroundColor('#ffffff');
  win.contentView.addChildView(view);
  const page = view.webContents;
  const fitView = () => {
    if (win.isDestroyed()) return;
    const { width, height } = win.getContentBounds();
    view.setBounds({ x: 0, y: TITLE_BAR_HEIGHT, width, height: Math.max(0, height - TITLE_BAR_HEIGHT) });
  };
  fitView();
  win.on('resize', fitView);

  // The window's own webContents (the strip) takes the keyboard when the window becomes key on
  // macOS, when the strip loads and on a click on it, as in a browser window (see the TabManager
  // constructor): hand it to the page.
  const focusPage = () => setImmediate(() => {
    if (win.isDestroyed() || page.isDestroyed() || !win.isFocused()) return;
    if (win.webContents.isFocused()) page.focus();
  });
  win.on('focus', focusPage);
  win.webContents.on('focus', focusPage);

  const extension = session.defaultSession.extensions.getExtension(opts.extensionId);
  const strip = {
    name: extension ? localizer(extension.path, extension.manifest)(extension.name) : '',
    // The action's icon, as the browser windows' strip shows it.
    icon: `crx://extension-icon/${opts.extensionId}/32/2?partition=_self`,
  };
  let stripReady = false;
  const updateStrip = () => {
    if (!stripReady || win.isDestroyed() || page.isDestroyed()) return;
    const color = titleBarColor(() => pageColor(view, updateStrip));
    win.webContents.executeJavaScript(`update(${JSON.stringify({ ...strip, color })})`).catch(() => {});
  };
  win.webContents.loadURL(POPUP_TITLE_BAR_PAGE_URL).then(() => {
    stripReady = true;
    updateStrip();
  }, () => {});
  const stopFollowingColor = onTitleBarColorChange(updateStrip);
  // The page's colour (setting 'page') is sampled once it stops loading.
  page.on('did-stop-loading', updateStrip);

  openPopups.set(opts.extensionId, win);
  win.on('closed', () => {
    stopFollowingColor();
    if (openPopups.get(opts.extensionId) === win) openPopups.delete(opts.extensionId);
    // A child view's page outlives its window unless closed.
    if (!page.isDestroyed()) page.close();
  });
  // The page's window.close() destroys its webContents, as in a tab view: the window goes with it.
  page.once('destroyed', () => {
    if (!win.isDestroyed()) win.close();
  });

  // Until the user drags the popup, every size change places it below the anchor
  // again, so a popup that grows after its first layout still hangs from its icon.
  // 'will-move' fires only for moves by the user, not for setBounds.
  let userMoved = false;
  win.on('will-move', () => {
    userMoved = true;
  });

  /**
   * Give the page `size` (or keep the current one) and place the window: below
   * the anchor, like a Chrome popup, then pulled inside the work area of its
   * display, so that all of it is on screen.
   */
  const layout = (size?: { width: number; height: number }) => {
    if (win.isDestroyed()) return;
    // The page's current size; the window adds the strip above it.
    const current = view.getBounds();

    const a = opts.anchorRect;
    const anchored = !!a && !userMoved && !opts.parent.isDestroyed();
    let anchorPoint: { x: number; y: number } | undefined;
    if (anchored) {
      const content = opts.parent.getContentBounds();
      // The anchor is in overlay coordinates, and the overlay sits below the title bar strip.
      const top = content.y + titleBarInset(opts.parent) + a.y + a.height + ANCHOR_GAP;
      anchorPoint = { x: content.x + a.x, y: top };
    }
    const area = (anchorPoint
      ? screen.getDisplayNearestPoint({ x: Math.round(anchorPoint.x), y: Math.round(anchorPoint.y) })
      : screen.getDisplayMatching(win.getBounds())
    ).workArea;

    const width = clamp(size?.width ?? current.width, BOUNDS.minWidth, Math.min(BOUNDS.maxWidth, area.width));
    const height = clamp(
      size?.height ?? current.height,
      BOUNDS.minHeight,
      Math.min(BOUNDS.maxHeight, area.height - TITLE_BAR_HEIGHT),
    ) + TITLE_BAR_HEIGHT;

    let { x, y } = win.getBounds();
    if (anchored && anchorPoint) {
      x = opts.alignment?.includes('right') ? anchorPoint.x : anchorPoint.x + a.width - width;
      y = anchorPoint.y;
    }
    x = clamp(x, area.x, area.x + area.width - width);
    y = clamp(y, area.y, area.y + area.height - height);
    win.setBounds({ x, y, width, height });
    fitView();
  };

  let shown = false;
  const showOnce = () => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    layout();
    win.show();
    // A hidden window's page cannot be captured: sample its colour now.
    updateStrip();
  };

  page.on('preferred-size-changed', (_event, size) => {
    layout(size);
    showOnce();
  });
  // Pages that never report a preferred size still get shown.
  page.once('did-finish-load', () => setTimeout(showOnce, 300));

  page.loadURL(opts.url).catch((err) => console.error(`[Extensions] popup failed to load ${opts.url}:`, err));
  return win;
}
