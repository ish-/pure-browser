import { Menu, WebContents, MenuItemConstructorOptions } from 'electron';

export function registerContextMenu(webContents: WebContents) {
  webContents.on('context-menu', (event, params) => {
    const template: MenuItemConstructorOptions[] = [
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
    ];

    const menu = Menu.buildFromTemplate(template);
    menu.popup();
  });
}
