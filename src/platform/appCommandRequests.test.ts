import { describe, expect, it, vi } from 'vitest'
import { requestAppCommand, subscribeAppCommandRequests } from './appCommandRequests'

describe('appCommandRequests', () => {
  it('routes a panel request to the app command runner until unsubscribed', () => {
    const run = vi.fn()
    const unsubscribe = subscribeAppCommandRequests(run)
    requestAppCommand('new.note')
    requestAppCommand({ id: 'quickEntry.open', source: 'manual' })
    expect(run.mock.calls).toEqual([[{ id: 'new.note' }], [{ id: 'quickEntry.open', source: 'manual' }]])
    unsubscribe()
    requestAppCommand('new.note')
    expect(run).toHaveBeenCalledTimes(2)
  })
})
