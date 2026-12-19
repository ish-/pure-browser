import { Menu, MenuItem, WebContents, MenuItemConstructorOptions, clipboard } from 'electron';
import { getExtensionContextMenuItems } from './extensions';
import { markReload } from './beforeUnload';

export interface ContextMenuLinkHandlers {
  openInNewTab?: (url: string) => void;
  openInNewTabAndSwitch?: (url: string) => void;
}

export function registerContextMenu(webContents: WebContents, linkHandlers?: ContextMenuLinkHandlers) {
  webContents.on('context-menu', (_event, params) => {
    const template: Array<MenuItemConstructorOptions | MenuItem> = [];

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
          label: 'Copy Link Address',
          click: () => {
            // Electron 44+: clipboard.writeText returns a Promise
            clipboard.writeText(params.linkURL).catch((err) => console.error('[contextMenu] copy failed:', err));
          }
        },
        { type: 'separator' }
      );
    }

    template.push(
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'selectAll' },
      { type: 'separator' },
      {
        label: 'Reload',
        click: () => {
          markReload(webContents);
          webContents.reload();
        }
      },
      { type: 'separator' },
    );

    // chrome.contextMenus items registered by extensions (tabs only)
    if (linkHandlers) {
      const extensionItems = getExtensionContextMenuItems(webContents, params);
      if (extensionItems.length > 0) template.push(...extensionItems, { type: 'separator' });
    }

    template.push(
      {
        label: 'Inspect Element',
        click: () => {
          webContents.inspectElement(params.x, params.y);
        }
      }
    );

    const menu = Menu.buildFromTemplate(template);
    menu.popup();
  });
}
