import { Menu, WebContents, MenuItemConstructorOptions } from 'electron';

export interface ContextMenuLinkHandlers {
  openInNewTab?: (url: string) => void;
  openInNewTabAndSwitch?: (url: string) => void;
}

export function registerContextMenu(webContents: WebContents, linkHandlers?: ContextMenuLinkHandlers) {
  webContents.on('context-menu', (_event, params) => {
    const template: MenuItemConstructorOptions[] = [];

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
            const { clipboard } = require('electron');
            clipboard.writeText(params.linkURL);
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
          webContents.reload();
        }
      },
      { type: 'separator' },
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
