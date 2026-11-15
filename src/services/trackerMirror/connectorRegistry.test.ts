import { describe, expect, it } from 'vitest'
import { availableTrackerKinds, loadTrackerConnector } from './connectorRegistry'

describe('tracker connector registry', () => {
  it('offers Asana in every build and loads its connector on demand', async () => {
    expect(availableTrackerKinds(false)).toContain('asana')
    const connector = await loadTrackerConnector('asana', () => Promise.reject(new Error('unused')))
    expect(connector?.tracker).toBe('asana')
  })

  it('offers GitLab in every build and loads its connector on demand', async () => {
    expect(availableTrackerKinds(false)).toContain('gitlab')
    const connector = await loadTrackerConnector('gitlab', () => Promise.reject(new Error('unused')))
    expect(connector?.tracker).toBe('gitlab')
    expect(connector?.capabilities).toMatchObject({ teams: false, unknownAccounts: 'mapping' })
  })

  it('offers the mock tracker only when allowed', () => {
    expect(availableTrackerKinds(false)).not.toContain('mock')
    expect(availableTrackerKinds(true)).toContain('mock')
  })
})
