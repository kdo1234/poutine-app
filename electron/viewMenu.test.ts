import { describe, expect, it } from 'vitest'
import { viewMenuItems } from './viewMenu'

const toggleSidebar = { label: 'Show/Hide Sidebar' }
const allTabs = { label: 'Show All Tabs' }
const entries = (isPackaged: boolean) => viewMenuItems({ isPackaged, toggleSidebar, allTabs }).map((item) => item.role ?? item.label ?? item.type)

describe('View menu (SM5)', () => {
  it('a packaged build lists zoom, full screen, the sidebar and all tabs, with no reload or developer tools', () => {
    expect(entries(true)).toEqual(['resetZoom', 'zoomIn', 'zoomOut', 'separator', 'togglefullscreen', 'Show/Hide Sidebar', 'Show All Tabs'])
  })

  it('an unpackaged build adds Reload, Force Reload and Toggle Developer Tools first', () => {
    expect(entries(false)).toEqual(['reload', 'forceReload', 'toggleDevTools', 'separator', ...entries(true)])
  })
})
