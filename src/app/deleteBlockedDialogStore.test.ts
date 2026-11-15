import { afterEach, describe, expect, it, vi } from 'vitest'
import { askDeleteBlocked, deleteBlockedSnapshot, settleDeleteBlocked, subscribeDeleteBlocked } from './deleteBlockedDialogStore'

const request = (label: string) => ({ label, message: `Can't delete ${label}`, linkers: [], holders: [], offer: null, overCap: false })

afterEach(() => settleDeleteBlocked({ action: 'cancel' }))

describe('the blocked dialog store', () => {
  it('holds one request, notifies, and settles the ask with the choice', async () => {
    const listener = vi.fn()
    const unsubscribe = subscribeDeleteBlocked(listener)
    const answer = askDeleteBlocked(request('a'))
    expect(deleteBlockedSnapshot()?.label).toBe('a')
    settleDeleteBlocked({ action: 'archive' })
    expect(await answer).toEqual({ action: 'archive' })
    expect(deleteBlockedSnapshot()).toBeNull()
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('a second ask while one is open settles the first as cancel', async () => {
    const first = askDeleteBlocked(request('a'))
    const second = askDeleteBlocked(request('b'))
    expect(await first).toEqual({ action: 'cancel' })
    expect(deleteBlockedSnapshot()?.label).toBe('b')
    settleDeleteBlocked({ action: 'archive' })
    expect(await second).toEqual({ action: 'archive' })
  })
})
