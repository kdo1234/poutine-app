import type { MenuItemConstructorOptions } from 'electron'

/**
 * The View menu (SM5). A packaged build lists only what a user needs: Actual Size, Zoom In/Out,
 * Enter Full Screen, Show/Hide Sidebar and Show All Tabs. Reload, Force Reload and Toggle Developer Tools (and
 * their shortcuts, which only the menu registers) exist only in an unpackaged build. The renderer
 * vetoes every unload outside quitting, so Reload never was a user feature.
 */
export function viewMenuItems(options: { isPackaged: boolean; toggleSidebar: MenuItemConstructorOptions; allTabs: MenuItemConstructorOptions }): MenuItemConstructorOptions[] {
  const developerItems: MenuItemConstructorOptions[] = options.isPackaged
    ? []
    : [{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' }]
  return [
    ...developerItems,
    { role: 'resetZoom' },
    { role: 'zoomIn' },
    { role: 'zoomOut' },
    { type: 'separator' },
    { role: 'togglefullscreen' },
    options.toggleSidebar,
    options.allTabs,
  ]
}
