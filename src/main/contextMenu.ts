import { BrowserWindow, Menu, MenuItem, WebContents, MenuItemConstructorOptions, clipboard } from 'electron';
import { getExtensionContextMenuItems } from './extensions';

/*
 * Right-click menus. Editing only in a text field, Copy for a selection. A web page's
 * (linkHandlers given) adds the link's items and the items of extensions, and shows nothing where
 * there is none of these. The browser's own pages (the overlay) have only the editing; their lists
 * show their own (popupListMenu, `ui:context-menu`) and cancel this one. Neither has Reload (⌘R) or
 * Inspect Element (DevTools: ⌘⌥I).
 */

export interface ContextMenuLinkHandlers {
  openInNewTab?: (url: string) => void;
  openInNewTabAndSwitch?: (url: string) => void;
}

/** Open a URL as the one tab of a new window (main.ts: createWindowWithUrls). */
let openInNewWindow: ((url: string) => void) | null = null;

export function setupContextMenu(host: { openInNewWindow: (url: string) => void }) {
  openInNewWindow = host.openInNewWindow;
}

type Template = Array<MenuItemConstructorOptions | MenuItem>;

const isSeparator = (item: MenuItemConstructorOptions | MenuItem) => item.type === 'separator';

/** Without separators at either end or two in a row. */
function tidy(template: Template): Template {
  const out: Template = [];
  for (const item of template) {
    if (isSeparator(item) && (out.length === 0 || isSeparator(out[out.length - 1]))) continue;
    out.push(item);
  }
  while (out.length && isSeparator(out[out.length - 1])) out.pop();
  return out;
}

/** A text field's menu, Copy for a selection, nothing elsewhere. */
function editItems(params: Electron.ContextMenuParams): Template {
  const flags = params.editFlags;
  if (params.isEditable) {
    return [
      { role: 'undo', enabled: flags.canUndo },
      { role: 'redo', enabled: flags.canRedo },
      { type: 'separator' },
      { role: 'cut', enabled: flags.canCut },
      { role: 'copy', enabled: flags.canCopy },
      { role: 'paste', enabled: flags.canPaste },
      { role: 'selectAll', enabled: flags.canSelectAll },
    ];
  }
  return params.selectionText ? [{ role: 'copy' }] : [];
}

export function registerContextMenu(webContents: WebContents, linkHandlers?: ContextMenuLinkHandlers) {
  webContents.on('context-menu', (_event, params) => {
    if (!linkHandlers) {
      const template = editItems(params);
      if (template.length) Menu.buildFromTemplate(template).popup();
      return;
    }

    const template: Template = [];

    // Link-specific items
    if (params.linkURL && linkHandlers) {
      template.push(
        {
          label: 'Open Link in New Tab',
          click: () => linkHandlers.openInNewTab?.(params.linkURL)
        },
        {
          label: 'Open Link in New Tab and Switch',
          click: () => linkHandlers.openInNewTabAndSwitch?.(params.linkURL)
        },
        {
          label: 'Open Link in New Window',
          click: () => openInNewWindow?.(params.linkURL)
        },
        {
          label: 'Copy Link Address',
          click: () => {
            // Electron 44+: clipboard.writeText returns a Promise
            clipboard.writeText(params.linkURL).catch((err) => console.error('[contextMenu] copy failed:', err));
          }
        },
        // Alt+click follows a link instead of saving it (src/preload/altClick.ts); saving is here.
        // Into the Downloads folder, or the save dialog, as the settings say (downloads.ts).
        ...(/^(https?|data):/i.test(params.linkURL)
          ? [{ label: 'Download Link', click: () => webContents.downloadURL(params.linkURL) }]
          : []),
        { type: 'separator' }
      );
    }

    template.push(...editItems(params), { type: 'separator' });

    // chrome.contextMenus items registered by extensions
    template.push(...getExtensionContextMenuItems(webContents, params));

    const items = tidy(template);
    if (items.length) Menu.buildFromTemplate(items).popup();
  });
}

/** One item of a list's own menu, from the page (browserAPI.showContextMenu). */
interface ListMenuItem {
  id?: unknown;
  label?: unknown;
  enabled?: unknown;
  /** Shown only: the list handles its keys itself */
  accelerator?: unknown;
  type?: unknown;
}

/** A list's own menu at the pointer; resolves with the chosen item's id, or null. */
export function popupListMenu(webContents: WebContents, items: unknown): Promise<string | null> {
  const window = BrowserWindow.fromWebContents(webContents);
  if (!window || !Array.isArray(items)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const template: Template = items.slice(0, 40).map((raw: ListMenuItem): MenuItemConstructorOptions => {
      if (raw?.type === 'separator') return { type: 'separator' };
      const id = String(raw?.id ?? '');
      return {
        label: String(raw?.label ?? id),
        enabled: raw?.enabled !== false,
        accelerator: typeof raw?.accelerator === 'string' ? raw.accelerator : undefined,
        registerAccelerator: false,
        click: () => resolve(id),
      };
    });
    // Closed without a choice. The null waits a moment in case the click is reported after the
    // close (the order on each platform is not verified).
    Menu.buildFromTemplate(tidy(template)).popup({ window, callback: () => setTimeout(() => resolve(null), 100) });
  });
}
