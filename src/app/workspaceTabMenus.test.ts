// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { MouseEvent } from 'react'
import type { OpenPanelMenuState, WorkspacePanel } from './types'
import { closeTabsMenuOptions, lastOpenedGroupIds, makeOpenCloseTabsMenu } from './workspaceTabMenus'
import { at } from '../test/at';

function panels(...ids: string[]): WorkspacePanel[] {
  return ids.map((id) => ({ id, vaultId: 'vault_test', type: 'task', taskId: id }))
}

describe('lastOpenedGroupIds', () => {
  it('is the right group holding the last opened tab', () => {
    expect(lastOpenedGroupIds(panels('a', 'b', 'c'), [['b', 'c']])).toEqual(['b', 'c'])
  })

  it('is the left group when the last opened tab is on the left', () => {
    expect(lastOpenedGroupIds(panels('a', 'b', 'c'), [['b']])).toEqual(['a', 'c'])
  })

  it('is empty without tabs', () => {
    expect(lastOpenedGroupIds([], [])).toEqual([])
  })
})

describe('closeTabsMenuOptions', () => {
  it('closes all, all but the last opened tab, or all but its group', () => {
    const close = vi.fn()
    const options = closeTabsMenuOptions(panels('a', 'b', 'c', 'd'), [['c', 'd']], close)
    expect(options.map((option) => [option.label, option.disabled])).toEqual([
      ['Close All Tabs', false],
      ['Close All But Last Opened Tab', false],
      ['Close All But Last Opened Group', false],
    ])
    for (const option of options) option.action?.()
    expect(close.mock.calls).toEqual([[['a', 'b', 'c', 'd']], [['a', 'b', 'c']], [['a', 'b']]])
  })

  it('disables what would close nothing', () => {
    expect(closeTabsMenuOptions([], [], vi.fn()).map((option) => option.disabled)).toEqual([true, true, true])
    expect(closeTabsMenuOptions(panels('a'), [], vi.fn()).map((option) => option.disabled)).toEqual([false, true, true])
  })
})

describe('makeOpenCloseTabsMenu', () => {
  it('opens the menu under its button for the tabs open when it opens, closing other menus', () => {
    let menu: OpenPanelMenuState = null
    const deps = {
      workspacePanelsRef: { current: panels('a', 'b') },
      rightWorkspaceTabGroupsRef: { current: [] as string[][] },
      closeWorkspacePanelsByIds: vi.fn(),
      setObjectContextMenu: vi.fn(),
      setWorkspaceTabContextMenu: vi.fn(),
      setOpenPanelMenu: vi.fn((next: OpenPanelMenuState) => { menu = next }),
    }
    const event = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      currentTarget: { getBoundingClientRect: () => ({ left: 12, bottom: 40 }) },
    } as unknown as MouseEvent<HTMLElement>

    makeOpenCloseTabsMenu(deps)(event)

    expect(event.preventDefault).toHaveBeenCalled()
    expect(deps.setObjectContextMenu).toHaveBeenCalledWith(null)
    expect(deps.setWorkspaceTabContextMenu).toHaveBeenCalledWith(null)
    expect(menu).toMatchObject({ x: 12, y: 40, label: 'tabs' })
    at(menu!.options!, 0).action!()
    expect(deps.closeWorkspacePanelsByIds).toHaveBeenCalledWith(['a', 'b'])
  })
})
