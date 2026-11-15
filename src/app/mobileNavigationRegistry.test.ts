// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { generatedSidebarItems } from '../domain/poutineRules'
import { mobileNavigationItems } from './mobileNavigationRegistry'

describe('mobile navigation registry', () => {
  it('derives mobile navigation items from the generated navigation registry', () => {
    const items = mobileNavigationItems({ mode: 'same-group' })
    const generatedVisibleItems = generatedSidebarItems.filter((item) => item.showInSidebar && !item.advancedOnly)

    expect(items.map((item) => item.id)).toEqual(generatedVisibleItems.map((item) => item.id))
    expect(items.find((item) => item.id === 'tasks')).toMatchObject({
      label: 'Tasks',
      iconName: 'task-status',
      action: { type: 'open-list', section: 'tasks', mode: 'same-group' },
      newAction: { type: 'new-object', kind: 'task', mode: 'same-group' },
    })
  })

  it('includes shared utility items and filters advanced-only entries by mode', () => {
    const items = mobileNavigationItems()

    expect(items.some((item) => item.id === 'settings')).toBe(true)
    expect(items.some((item) => item.id === 'docs')).toBe(true)
    expect(items.some((item) => item.id === 'jobs')).toBe(true)
    expect(items.some((item) => item.id === 'integrity')).toBe(true)
    expect(items.some((item) => item.id === 'schema')).toBe(false)
    expect(items.some((item) => item.id === 'sql')).toBe(false)

    const advancedItems = mobileNavigationItems({ advancedMode: true })
    expect(advancedItems.some((item) => item.id === 'jobs')).toBe(true)
    expect(advancedItems.find((item) => item.id === 'modelInfo')).toMatchObject({
      label: 'Models',
      iconName: 'brain',
      action: { type: 'open-utility', utility: 'model-info', mode: undefined },
    })
    expect(advancedItems.find((item) => item.id === 'models')?.action).toEqual({ type: 'open-eval', evalTab: 'model-comparison', mode: undefined })
    expect(advancedItems.find((item) => item.id === 'models')?.label).toBe('Compare')
  })
})
