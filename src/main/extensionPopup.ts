import { BrowserWindow, session } from 'electron';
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

  // Below the anchor, like a Chrome popup; afterwards the user may drag it anywhere.
  const placeBelowAnchor = () => {
    const a = opts.anchorRect;
    if (!a || opts.parent.isDestroyed()) return;
    const content = opts.parent.getContentBounds();
    const [width] = win.getSize();
    const x = opts.alignment?.includes('right') ? content.x + a.x : content.x + a.x + a.width - width;
    // The anchor is in overlay coordinates, and the overlay sits below the title bar strip.
    const y = content.y + titleBarInset(opts.parent) + a.y + a.height + ANCHOR_GAP;
    win.setPosition(Math.round(Math.max(content.x, x)), Math.round(y));
  };

  let shown = false;
  const showOnce = () => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    placeBelowAnchor();
    win.show();
  };

  win.webContents.on('preferred-size-changed', (_event, size) => {
    win.setContentSize(
      clamp(size.width, BOUNDS.minWidth, BOUNDS.maxWidth),
      clamp(size.height, BOUNDS.minHeight, BOUNDS.maxHeight),
    );
    showOnce();
  });
  // Pages that never report a preferred size still get shown.
  win.webContents.once('did-finish-load', () => setTimeout(showOnce, 300));

  win.loadURL(opts.url).catch((err) => console.error(`[Extensions] popup failed to load ${opts.url}:`, err));
  return win;
}
