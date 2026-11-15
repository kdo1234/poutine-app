// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { browserPanelIds, removedBrowserPanelIds } from './browserPanelLifecycle'
import type { WorkspacePanel } from './types'

const panels: WorkspacePanel[] = [
  { id: 'welcome', vaultId: 'vault_test', type: 'welcome' },
  { id: 'browser:a', vaultId: 'vault_test', type: 'browser', url: 'https://example.com/' },
  { id: 'browser:b', vaultId: 'vault_test', type: 'browser' },
  { id: 'utility:jobs', vaultId: 'vault_test', type: 'utility', utility: 'jobs' },
]

describe('browserPanelIds', () => {
  it('returns only browser panel ids', () => {
    expect(browserPanelIds(panels)).toEqual(['browser:a', 'browser:b'])
  })
})

describe('removedBrowserPanelIds', () => {
  it('reports browser panels that left the list', () => {
    const next = panels.filter((panel) => panel.id !== 'browser:a')
    expect(removedBrowserPanelIds(panels, next)).toEqual(['browser:a'])
  })

  it('ignores non-browser removals and unchanged lists', () => {
    const next = panels.filter((panel) => panel.id !== 'utility:jobs')
    expect(removedBrowserPanelIds(panels, next)).toEqual([])
    expect(removedBrowserPanelIds(panels, panels)).toEqual([])
  })

  it('handles additions without reporting anything', () => {
    const next: WorkspacePanel[] = [...panels, { id: 'browser:c', vaultId: 'vault_test', type: 'browser' }]
    expect(removedBrowserPanelIds(panels, next)).toEqual([])
  })
})
