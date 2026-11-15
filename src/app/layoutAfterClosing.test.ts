// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { activeRightTabIdsAfterClosing, layoutAfterClosing, tabGroupsWithout, type WorkspaceTabLayoutState } from './appState'
import type { WorkspacePanel } from './types'

function panels(...ids: string[]): WorkspacePanel[] {
  return ids.map((id) => ({ id, vaultId: 'vault_test', type: 'task', taskId: id }))
}

function layout(overrides: Partial<WorkspaceTabLayoutState> & { panelIds: string[] }): WorkspaceTabLayoutState {
  const { panelIds, ...rest } = overrides
  return {
    workspacePanels: panels(...panelIds),
    rightWorkspaceTabGroups: [],
    activeWorkspaceTabId: '',
    activeRightWorkspaceTabIds: [],
    focusedWorkspacePanelId: '',
    ...rest,
  }
}

const ids = (state: WorkspaceTabLayoutState) => state.workspacePanels.map((panel) => panel.id)

describe('tabGroupsWithout', () => {
  it('drops one id or a set of ids and any group left empty', () => {
    expect(tabGroupsWithout([['a', 'b'], ['c']], 'c')).toEqual([['a', 'b']])
    expect(tabGroupsWithout([['a', 'b'], ['c', 'd']], new Set(['a', 'd']))).toEqual([['b'], ['c']])
    expect(tabGroupsWithout([], 'a')).toEqual([])
  })
})

describe('activeRightTabIdsAfterClosing', () => {
  it('keeps each surviving group\'s active tab, else its last, aligned with the group it belonged to', () => {
    // The middle group closes entirely: the third group keeps its own active tab.
    expect(activeRightTabIdsAfterClosing([['a', 'b'], ['c'], ['d', 'e']], ['b', 'c', 'd'], new Set(['b', 'c'])))
      .toEqual(['a', 'd'])
  })
})

describe('layoutAfterClosing (APP-1: one owner for the next layout after closing tabs)', () => {
  // panelLifecycle.makeCloseWorkspacePanel: one tab, closed from its header or tab.
  it('focuses the previous tab in the same stack when the focused active tab closes', () => {
    const next = layoutAfterClosing(layout({
      panelIds: ['t', 'n', 'c'], rightWorkspaceTabGroups: [['t', 'n', 'c']], activeRightWorkspaceTabIds: ['c'], focusedWorkspacePanelId: 'c',
    }), new Set(['c']))
    expect(next).toMatchObject({ rightWorkspaceTabGroups: [['t', 'n']], activeRightWorkspaceTabIds: ['n'], focusedWorkspacePanelId: 'n' })
    expect(ids(next)).toEqual(['t', 'n'])
  })

  it('keeps focus when an inactive tab closes', () => {
    const next = layoutAfterClosing(layout({
      panelIds: ['t', 'n', 'c'], rightWorkspaceTabGroups: [['t', 'n', 'c']], activeRightWorkspaceTabIds: ['c'], focusedWorkspacePanelId: 'c',
    }), new Set(['t']))
    expect(next).toMatchObject({ activeRightWorkspaceTabIds: ['c'], focusedWorkspacePanelId: 'c' })
  })

  it('activates and focuses the last remaining left tab when the active left tab closes, never a right tab', () => {
    const next = layoutAfterClosing(layout({
      panelIds: ['l1', 'l2', 'r1'], rightWorkspaceTabGroups: [['r1']], activeWorkspaceTabId: 'l2', activeRightWorkspaceTabIds: ['r1'], focusedWorkspacePanelId: 'l2',
    }), new Set(['l2']))
    expect(next).toMatchObject({ activeWorkspaceTabId: 'l1', focusedWorkspacePanelId: 'l1', activeRightWorkspaceTabIds: ['r1'] })
  })

  it('closes a retargeted panel id a save before close returned alongside the requested one', () => {
    const next = layoutAfterClosing(layout({
      panelIds: ['task', 'person:saved'], activeWorkspaceTabId: 'person:', focusedWorkspacePanelId: 'person:',
    }), new Set(['person:', 'person:saved']))
    expect(next).toMatchObject({ activeWorkspaceTabId: 'task', focusedWorkspacePanelId: 'task' })
    expect(ids(next)).toEqual(['task'])
  })

  // AppShellInner close-tabs menu (closeWorkspacePanelsByIds): bulk closes.
  it('empties the layout when every tab closes', () => {
    const next = layoutAfterClosing(layout({
      panelIds: ['a', 'b', 'c'], rightWorkspaceTabGroups: [['c']], activeWorkspaceTabId: 'b', activeRightWorkspaceTabIds: ['c'], focusedWorkspacePanelId: 'c',
    }), new Set(['a', 'b', 'c']))
    expect(next).toEqual({ workspacePanels: [], rightWorkspaceTabGroups: [], activeWorkspaceTabId: '', activeRightWorkspaceTabIds: [], focusedWorkspacePanelId: '' })
  })

  it('keeps only the last opened tab and focuses it', () => {
    const next = layoutAfterClosing(layout({
      panelIds: ['a', 'b', 'c'], rightWorkspaceTabGroups: [['b', 'c']], activeWorkspaceTabId: 'a', activeRightWorkspaceTabIds: ['b'], focusedWorkspacePanelId: 'a',
    }), new Set(['a', 'b']))
    expect(next).toMatchObject({ rightWorkspaceTabGroups: [['c']], activeWorkspaceTabId: '', activeRightWorkspaceTabIds: ['c'], focusedWorkspacePanelId: 'c' })
  })

  it('keeps the last opened group, its active tab and a focus inside it', () => {
    const next = layoutAfterClosing(layout({
      panelIds: ['a', 'b', 'c', 'd'], rightWorkspaceTabGroups: [['c', 'd']], activeWorkspaceTabId: 'b', activeRightWorkspaceTabIds: ['c'], focusedWorkspacePanelId: 'c',
    }), new Set(['a', 'b']))
    expect(next).toMatchObject({ rightWorkspaceTabGroups: [['c', 'd']], activeWorkspaceTabId: '', activeRightWorkspaceTabIds: ['c'], focusedWorkspacePanelId: 'c' })
  })

  it('moves focus from a closed group to the next group\'s active tab before the left group', () => {
    const next = layoutAfterClosing(layout({
      panelIds: ['l', 'r1', 'r2'], rightWorkspaceTabGroups: [['r1'], ['r2']], activeWorkspaceTabId: 'l', activeRightWorkspaceTabIds: ['r1', 'r2'], focusedWorkspacePanelId: 'r2',
    }), new Set(['r2']))
    expect(next).toMatchObject({ rightWorkspaceTabGroups: [['r1']], activeRightWorkspaceTabIds: ['r1'], focusedWorkspacePanelId: 'r1' })
  })

  // WorkspaceTabs group menus (closeTabIds): close others / to the side / all in a group.
  it('closes the other tabs in a right group and keeps the other groups\' active tabs', () => {
    const next = layoutAfterClosing(layout({
      panelIds: ['l', 'a', 'b', 'c', 'x', 'y'], rightWorkspaceTabGroups: [['a', 'b', 'c'], ['x', 'y']], activeWorkspaceTabId: 'l',
      activeRightWorkspaceTabIds: ['c', 'x'], focusedWorkspacePanelId: 'x',
    }), new Set(['a', 'c']))
    expect(next).toMatchObject({ rightWorkspaceTabGroups: [['b'], ['x', 'y']], activeRightWorkspaceTabIds: ['b', 'x'], focusedWorkspacePanelId: 'x', activeWorkspaceTabId: 'l' })
  })

  it('closes tabs to the right of the left group\'s active tab and keeps it active', () => {
    const next = layoutAfterClosing(layout({
      panelIds: ['a', 'b', 'c'], activeWorkspaceTabId: 'a', focusedWorkspacePanelId: 'a',
    }), new Set(['b', 'c']))
    expect(next).toMatchObject({ activeWorkspaceTabId: 'a', focusedWorkspacePanelId: 'a' })
    expect(ids(next)).toEqual(['a'])
  })

  it('moves focus off a group whose tabs all closed', () => {
    const next = layoutAfterClosing(layout({
      panelIds: ['l', 'a', 'b'], rightWorkspaceTabGroups: [['a', 'b']], activeWorkspaceTabId: 'l', activeRightWorkspaceTabIds: ['b'], focusedWorkspacePanelId: 'b',
    }), new Set(['a', 'b']))
    expect(next).toMatchObject({ rightWorkspaceTabGroups: [], activeRightWorkspaceTabIds: [], activeWorkspaceTabId: 'l', focusedWorkspacePanelId: 'l' })
  })

  it('picks a focus when nothing was focused', () => {
    const next = layoutAfterClosing(layout({ panelIds: ['a', 'b'], activeWorkspaceTabId: 'a' }), new Set(['a']))
    expect(next).toMatchObject({ activeWorkspaceTabId: 'b', focusedWorkspacePanelId: 'b' })
  })
})
