import { BrowserWindow, screen, session } from 'electron';
import { titleBarInset } from './windowControls';

/**
 * Extension action popups as regular small windows: native frame, traffic
 * lights, draggable by the title bar, closed with Cmd/Ctrl+W (see the 'Close
 * Tab' menu item in main.ts), the close button or the page's window.close().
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
    width: INITIAL.width,
    height: INITIAL.height,
    useContentSize: true,
    resizable: false, // the page decides its size
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      session: session.defaultSession,
      sandbox: true, // required by the extension API preload
      contextIsolation: true,
      nodeIntegration: false,
      enablePreferredSizeMode: true,
    },
  });
  openPopups.set(opts.extensionId, win);
  win.on('closed', () => {
    if (openPopups.get(opts.extensionId) === win) openPopups.delete(opts.extensionId);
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
    const [outerWidth, outerHeight] = win.getSize();
    const [contentWidth, contentHeight] = win.getContentSize();
    // The native title bar.
    const frame = { width: outerWidth - contentWidth, height: outerHeight - contentHeight };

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

    const width = clamp(
      size?.width ?? contentWidth,
      BOUNDS.minWidth,
      Math.min(BOUNDS.maxWidth, area.width - frame.width),
    ) + frame.width;
    const height = clamp(
      size?.height ?? contentHeight,
      BOUNDS.minHeight,
      Math.min(BOUNDS.maxHeight, area.height - frame.height),
    ) + frame.height;

    let { x, y } = win.getBounds();
    if (anchored && anchorPoint) {
      x = opts.alignment?.includes('right') ? anchorPoint.x : anchorPoint.x + a.width - width;
      y = anchorPoint.y;
    }
    x = clamp(x, area.x, area.x + area.width - width);
    y = clamp(y, area.y, area.y + area.height - height);
    win.setBounds({ x, y, width, height });
  };

  let shown = false;
  const showOnce = () => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    layout();
    win.show();
  };

  win.webContents.on('preferred-size-changed', (_event, size) => {
    layout(size);
    showOnce();
  });
  // Pages that never report a preferred size still get shown.
  win.webContents.once('did-finish-load', () => setTimeout(showOnce, 300));

  win.loadURL(opts.url).catch((err) => console.error(`[Extensions] popup failed to load ${opts.url}:`, err));
  return win;
}
