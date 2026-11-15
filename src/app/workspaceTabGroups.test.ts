// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { swipeTargetInGroup } from './workspaceTabGroups'

describe('workspaceTabGroups', () => {
  it('returns the adjacent tab in the same group', () => {
    const group = { activeTabId: 'list:projects', tabIds: ['list:people', 'list:projects', 'list:tasks'] }

    expect(swipeTargetInGroup(group, 'back')).toBe('list:people')
    expect(swipeTargetInGroup(group, 'forward')).toBe('list:tasks')
  })

  it('returns null at group boundaries', () => {
    expect(swipeTargetInGroup({ activeTabId: 'list:people', tabIds: ['list:people', 'list:projects'] }, 'back')).toBeNull()
    expect(swipeTargetInGroup({ activeTabId: 'list:projects', tabIds: ['list:people', 'list:projects'] }, 'forward')).toBeNull()
  })

  it('ignores utility tabs when resolving swipe targets', () => {
    const group = { activeTabId: 'list:people', tabIds: ['list:people', 'utility:tabs', 'list:projects'] }

    expect(swipeTargetInGroup(group, 'forward')).toBe('list:projects')
  })

  it('returns null when the active tab is not in the group', () => {
    expect(swipeTargetInGroup({ activeTabId: 'list:tasks', tabIds: ['list:people', 'list:projects'] }, 'forward')).toBeNull()
  })
})
