import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useWorkspaceGroupCapacityFold } from './workspaceGroupCapacity'

function foldContext(deviceClass: 'ipad' | 'mac') {
  const element = document.createElement('div')
  Object.defineProperty(element, 'clientWidth', { value: 400 })
  return {
    deviceClass,
    workspaceTabsRef: { current: element },
    workspacePanelIds: ['left', 'a', 'b'] as string[],
    rightWorkspaceTabGroupsRef: { current: [['a'], ['b']] },
    activeRightWorkspaceTabIdsRef: { current: ['a', 'b'] },
    activeWorkspaceTabIdRef: { current: 'left' },
    setRightWorkspaceTabGroups: vi.fn(),
    setActiveRightWorkspaceTabIds: vi.fn(),
    setActiveWorkspaceTabId: vi.fn(),
  }
}

describe('useWorkspaceGroupCapacityFold', () => {
  it('folds an iPad layout with more columns than fit, writing the refs and the setters', () => {
    const context = foldContext('ipad')
    renderHook(() => useWorkspaceGroupCapacityFold(context))
    expect(context.rightWorkspaceTabGroupsRef.current).toEqual([])
    expect(context.activeRightWorkspaceTabIdsRef.current).toEqual([])
    expect(context.activeWorkspaceTabIdRef.current).toBe('b')
    expect(context.setRightWorkspaceTabGroups).toHaveBeenCalledWith([])
    expect(context.setActiveWorkspaceTabId).toHaveBeenCalledWith('b')
  })

  it('leaves the layout alone off the iPad', () => {
    const context = foldContext('mac')
    renderHook(() => useWorkspaceGroupCapacityFold(context))
    expect(context.rightWorkspaceTabGroupsRef.current).toEqual([['a'], ['b']])
    expect(context.setRightWorkspaceTabGroups).not.toHaveBeenCalled()
  })
})
