import { describe, expect, it, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'

const listMock = vi.fn()
let subscribeCallback: (() => void) | null = null
const subscribeMock = vi.fn((cb: () => void) => {
  subscribeCallback = cb
  return () => { subscribeCallback = null }
})

let lanSyncCallback: ((event: { kind: string }) => void) | null = null
const resolveUnrelatedMock = vi.fn(async () => undefined)
vi.mock('../platform/platformApi', () => {
  const api = () => ({
    listSyncConflicts: listMock, onSyncConflictEvent: subscribeMock, resolveUnrelatedSyncHistory: resolveUnrelatedMock,
    onLanSyncEvent: (cb: (event: { kind: string }) => void) => { lanSyncCallback = cb; return () => { lanSyncCallback = null } },
  })
  return {
    platformApi: api,
    corePlatformApi: api,
    platformCapability: () => api(),
    platformMethod: (name: string) => {
      const value = (api() as Record<string, unknown>)[name]
      return typeof value === 'function' ? value : null
    },
  }
})

function conflict(device: string, objectPath: string) {
  return { id: `${device}:${objectPath}`, device, objectPath, objectType: 'task', autoMergedFields: [], pendingFields: ['title'], fieldChanges: [{ field: 'title', localValue: 'a', remoteValue: 'b' }] }
}

// The store is a module-level singleton; reset modules so each test starts clean.
async function freshHook() {
  vi.resetModules()
  const mod = await import('./syncConflictCount')
  return mod
}

describe('useSyncConflictCount', () => {
  beforeEach(() => {
    listMock.mockReset()
    subscribeMock.mockClear()
    subscribeCallback = null
  })

  it('counts distinct objects in conflict and updates on the conflict event', async () => {
    // Two entries on the SAME object → one object in conflict; plus a second object.
    listMock.mockResolvedValue({ heldDeletions: [], conflicts: [conflict('iPad', 'task/a.toml'), conflict('iPad', 'task/a.toml'), conflict('iPad', 'task/b.toml')] })
    const { useSyncConflictCount } = await freshHook()
    const { result } = renderHook(() => useSyncConflictCount(['/vault']))
    await waitFor(() => expect(result.current).toBe(2))
    expect(listMock).toHaveBeenCalledWith({ root: '/vault' })

    // A resolution clears one object → the badge drops to 1 when the event fires.
    listMock.mockResolvedValue({ heldDeletions: [], conflicts: [conflict('iPad', 'task/b.toml')] })
    act(() => { subscribeCallback?.() })
    await waitFor(() => expect(result.current).toBe(1))

    // A held mass deletion (Y2) needs attention too.
    listMock.mockResolvedValue({ heldDeletions: [{ id: 'iPad', device: 'iPad', files: {}, vaultFileCount: 12, heldAt: '' }], conflicts: [conflict('iPad', 'task/b.toml')] })
    act(() => { subscribeCallback?.() })
    await waitFor(() => expect(result.current).toBe(2))
  })

  it('SY6: a restored-history question read after a sync round is a notice whose answers reach the platform, and an answered one resolves', async () => {
    listMock.mockResolvedValue({ heldDeletions: [], conflicts: [] })
    const { useSyncConflictCount } = await freshHook()
    const notices = await import('./appNoticeStore')
    const { result } = renderHook(() => useSyncConflictCount(['/vault']))
    await waitFor(() => expect(result.current).toBe(0))

    const question = { id: 'peer-1', device: 'peer-1', deviceName: 'Travel iPad', localHead: 'a', incomingHead: 'b', incomingRoots: ['r'], cause: 'startedOver' as const, askedAt: '', declined: false }
    listMock.mockResolvedValue({ heldDeletions: [], conflicts: [], unrelatedHistories: [question] })
    act(() => { lanSyncCallback?.({ kind: 'sync_complete' }) })
    await waitFor(() => expect(result.current).toBe(1))
    const { result: shown } = renderHook(() => notices.useAppNotices())
    const notice = shown.current.find((item) => item.key === 'unrelated-history:/vault:peer-1')
    expect(notice?.title).toBe('Sync paused')
    expect(notice?.message).toBe("Travel iPad's copy of this vault and this device's no longer share any history: one of them was started over. Sync with Travel iPad is paused until you choose. Keep this device's vault, or use Travel iPad's: that replaces the notes on this device.")
    expect([notice?.action?.label, notice?.secondaryAction?.label]).toEqual(["Keep This Device's", "Use Travel iPad's"])

    act(() => { if (notice?.secondaryAction) notices.runAppNoticeAction(notice.secondaryAction) })
    expect(resolveUnrelatedMock).toHaveBeenCalledWith({ root: '/vault', id: 'peer-1', decision: 'keepIncoming' })
    expect(shown.current.some((item) => item.key.startsWith('unrelated-history:'))).toBe(false)

    // A question the other device's user settled is gone from the next read: its notice resolves.
    listMock.mockResolvedValue({ heldDeletions: [], conflicts: [], unrelatedHistories: [question] })
    act(() => { lanSyncCallback?.({ kind: 'error' }) })
    await waitFor(() => expect(shown.current.some((item) => item.key === 'unrelated-history:/vault:peer-1')).toBe(true))
    listMock.mockResolvedValue({ heldDeletions: [], conflicts: [], unrelatedHistories: [] })
    act(() => { lanSyncCallback?.({ kind: 'sync_complete' }) })
    await waitFor(() => expect(shown.current.some((item) => item.key.startsWith('unrelated-history:'))).toBe(false))
  })

  it('SY6: a declined question is a notice that asks again, and no longer counts as waiting on the user', async () => {
    const declined = { id: 'peer-1', device: 'peer-1', deviceName: 'Travel iPad', localHead: 'a', incomingHead: 'b', incomingRoots: ['r'], cause: 'startedOver' as const, askedAt: '', declined: true }
    listMock.mockResolvedValue({ heldDeletions: [], conflicts: [], unrelatedHistories: [declined] })
    const { useSyncConflictCount } = await freshHook()
    const notices = await import('./appNoticeStore')
    const { result } = renderHook(() => useSyncConflictCount(['/vault']))
    const { result: shown } = renderHook(() => notices.useAppNotices())
    await waitFor(() => expect(shown.current.some((item) => item.key === 'unrelated-history:/vault:peer-1')).toBe(true))
    expect(result.current).toBe(0)
    const notice = shown.current.find((item) => item.key === 'unrelated-history:/vault:peer-1')
    expect(notice?.action?.label).toBe('Ask Again')
    act(() => { if (notice?.action) notices.runAppNoticeAction(notice.action) })
    expect(resolveUnrelatedMock).toHaveBeenCalledWith({ root: '/vault', id: 'peer-1', decision: 'askAgain' })
  })

  it('FORK-CHOICE: a forked-push question is the same notice, its answer reaches the platform, and a kept one offers only Ask Again', async () => {
    listMock.mockResolvedValue({ heldDeletions: [], conflicts: [] })
    const { useSyncConflictCount } = await freshHook()
    const notices = await import('./appNoticeStore')
    const { result } = renderHook(() => useSyncConflictCount(['/vault']))
    await waitFor(() => expect(result.current).toBe(0))

    const side = { commits: 1, fileCount: 1, files: ['objects/a.toml'] }
    const forked = { id: 'peer-1', device: 'peer-1', deviceName: 'Travel iPad', localHead: 'p', incomingHead: 'h', incomingRoots: [], cause: 'forked' as const, askedAt: '', declined: false, localSide: side, incomingSide: side }
    listMock.mockResolvedValue({ heldDeletions: [], conflicts: [], unrelatedHistories: [forked] })
    act(() => { lanSyncCallback?.({ kind: 'error' }) })
    await waitFor(() => expect(result.current).toBe(1))
    const { result: shown } = renderHook(() => notices.useAppNotices())
    const notice = shown.current.find((item) => item.key === 'unrelated-history:/vault:peer-1')
    expect([notice?.action?.label, notice?.secondaryAction?.label]).toEqual(['Keep Held Changes', "Use Travel iPad's"])
    // FORK-CHOICE-2: the platform lists a kept one while it can be asked again; it waits on nothing, so it is no count.
    // FORK-CHOICE-3: the answer itself re-reads, so Ask Again shows with no conflict event or sync's end.
    listMock.mockResolvedValue({ heldDeletions: [], conflicts: [], unrelatedHistories: [{ ...forked, declined: true }] })
    act(() => { if (notice?.action) notices.runAppNoticeAction(notice.action) })
    expect(resolveUnrelatedMock).toHaveBeenCalledWith({ root: '/vault', id: 'peer-1', decision: 'keepLocal' })
    await waitFor(() => expect(shown.current.find((item) => item.key === 'unrelated-history:/vault:peer-1')?.action?.label).toBe('Ask Again'))
    expect(result.current).toBe(0)
    const kept = shown.current.find((item) => item.key === 'unrelated-history:/vault:peer-1')
    expect([kept?.noticeClass, kept?.secondaryAction]).toEqual(['info', undefined])
    act(() => { if (kept?.action) notices.runAppNoticeAction(kept.action) })
    expect(resolveUnrelatedMock).toHaveBeenLastCalledWith({ root: '/vault', id: 'peer-1', decision: 'askAgain' })

    listMock.mockResolvedValue({ heldDeletions: [], conflicts: [], unrelatedHistories: [] })
    act(() => { lanSyncCallback?.({ kind: 'sync_complete' }) })
    await waitFor(() => expect(shown.current.some((item) => item.key.startsWith('unrelated-history:'))).toBe(false))
  })

  it('refreshSyncConflictCount re-reads on demand', async () => {
    listMock.mockResolvedValue({ heldDeletions: [], conflicts: [] })
    const { useSyncConflictCount, refreshSyncConflictCount } = await freshHook()
    const { result } = renderHook(() => useSyncConflictCount(['/vault']))
    await waitFor(() => expect(result.current).toBe(0))
    listMock.mockResolvedValue({ heldDeletions: [], conflicts: [conflict('mac', 'task/c.toml')] })
    act(() => { refreshSyncConflictCount() })
    await waitFor(() => expect(result.current).toBe(1))
  })

  it('counts the conflicts of every mounted vault, each read from its own inbox', async () => {
    listMock.mockImplementation(async ({ root }: { root: string }) => ({
      heldDeletions: [],
      conflicts: root === '/work' ? [conflict('iPad', 'task/a.toml'), conflict('iPad', 'task/w.toml')] : [conflict('iPad', 'task/a.toml')],
    }))
    const { useSyncConflictCount } = await freshHook()
    const { result, rerender } = renderHook(({ roots }) => useSyncConflictCount(roots), { initialProps: { roots: ['/vault', '/work'] } })
    // The same object path in two vaults is two objects in conflict.
    await waitFor(() => expect(result.current).toBe(3))
    expect(listMock).toHaveBeenCalledWith({ root: '/work' })

    // A vault whose inbox read fails keeps its last count; an unmounted vault drops out.
    listMock.mockImplementation(async ({ root }: { root: string }) => {
      if (root === '/work') throw new Error('helper restarting')
      return { heldDeletions: [], conflicts: [] }
    })
    act(() => { subscribeCallback?.() })
    await waitFor(() => expect(result.current).toBe(2))
    rerender({ roots: ['/vault'] })
    await waitFor(() => expect(result.current).toBe(0))
  })
})
