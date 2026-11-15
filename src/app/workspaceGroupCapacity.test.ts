// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { canOpenAnotherWorkspaceGroup, foldWorkspaceGroupsToCapacity, workspaceGroupCapacity } from './workspaceGroupCapacity'

describe('workspaceGroupCapacity', () => {
  it('keeps iPad columns at least 360 pt wide, Mac columns at least 240 px, and the iPhone shows one', () => {
    expect(workspaceGroupCapacity('ipad', 758)).toBe(2) // portrait beside the sidebar
    expect(workspaceGroupCapacity('ipad', 1100)).toBe(3) // landscape beside the sidebar
    expect(workspaceGroupCapacity('ipad', 320)).toBe(1) // a narrow Split View window
    expect(workspaceGroupCapacity('ipad', 0)).toBe(1)
    expect(workspaceGroupCapacity('iphone', 1200)).toBe(1)
    // Random UI walk, desktop seed 2: five sidebar sections in a 1024 px window (784 px of workspace).
    expect(workspaceGroupCapacity('mac', 784)).toBe(3)
    expect(workspaceGroupCapacity('mac', 400)).toBe(1)
    expect(workspaceGroupCapacity('mac', 0)).toBe(Number.POSITIVE_INFINITY)
  })

  it('counts the left group when deciding whether another column fits', () => {
    expect(canOpenAnotherWorkspaceGroup({ hasLeftGroup: true, rightGroups: [['a']] }, 2)).toBe(false)
    expect(canOpenAnotherWorkspaceGroup({ hasLeftGroup: false, rightGroups: [['a']] }, 2)).toBe(true)
    expect(canOpenAnotherWorkspaceGroup({ hasLeftGroup: true, rightGroups: [] }, 2)).toBe(true)
  })

  it('folds extra columns into the rightmost kept one, keeping the most recent active tab', () => {
    expect(foldWorkspaceGroupsToCapacity({ hasLeftGroup: true, rightGroups: [['a'], ['b', 'c']], activeRightIds: ['a', 'c'] }, 2))
      .toEqual({ rightGroups: [['a', 'b', 'c']], activeRightIds: ['c'] })
    expect(foldWorkspaceGroupsToCapacity({ hasLeftGroup: true, rightGroups: [['a'], ['b']], activeRightIds: ['a', 'b'] }, 1))
      .toEqual({ rightGroups: [], activeRightIds: [], activeLeftId: 'b' })
    expect(foldWorkspaceGroupsToCapacity({ hasLeftGroup: false, rightGroups: [['a'], ['b'], ['c']], activeRightIds: ['a', 'b', 'c'] }, 2))
      .toEqual({ rightGroups: [['a'], ['b', 'c']], activeRightIds: ['a', 'c'] })
    expect(foldWorkspaceGroupsToCapacity({ hasLeftGroup: true, rightGroups: [['a']], activeRightIds: ['a'] }, 2)).toBeNull()
  })
})
