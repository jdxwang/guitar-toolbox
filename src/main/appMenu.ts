import type { MenuItemConstructorOptions } from 'electron';

interface AppMenuOptions {
  isMac: boolean;
  /** Development only. The packaged app has no Reload item or shortcut. */
  onReload: ((ignoreCache: boolean) => void) | null;
}

/** Electron's default menu, except that Reload is optional and can ask before running. */
export function buildAppMenuTemplate({
  isMac,
  onReload,
}: AppMenuOptions): MenuItemConstructorOptions[] {
  const reloadItems: MenuItemConstructorOptions[] = onReload
    ? [
        {
          id: 'reload',
          label: 'Reload',
          accelerator: 'CmdOrCtrl+R',
          click: () => onReload(false),
        },
        {
          id: 'force-reload',
          label: 'Force Reload',
          accelerator: 'Shift+CmdOrCtrl+R',
          click: () => onReload(true),
        },
      ]
    : [];

  return [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        ...reloadItems,
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
}
