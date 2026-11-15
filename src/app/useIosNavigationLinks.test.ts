import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { useIosNavigationLinks } from './useIosNavigationLinks'
import { initIOSNativeBridge } from '../platform/iosNativeBridge'
import { defaultTaskListFilters } from '../domain/taskListFilters'

vi.mock('./deviceClass', () => ({ isMobileBuild: () => true }))
const setOpenVault = vi.hoisted(() => vi.fn(async (_options: { vaultId: string }) => ({ ok: true as const })))
vi.mock('../platform/nativeQuickCapture', () => ({ PoutineCapture: { setOpenVault } }))

function makeDeps() {
  return {
    openTasksList: vi.fn(),
    setTaskListFilters: vi.fn(),
    openObject: vi.fn(),
    showMessage: vi.fn(),
    vaultId: 'vault_here',
    vaultName: () => undefined,
  }
}

// The window's native link queue (WebLayerDeepLinkInbox), as PoutineCapture.takeDeepLinks answers it.
const nativeQueue: Array<{ url: string; path: string; query: string }> = []

function dispatchDeepLink(url: string) {
  nativeQueue.push({ url, path: '', query: '' })
  window.dispatchEvent(new CustomEvent('poutineDeepLinkPending', { detail: {} }))
}

describe('useIosNavigationLinks', () => {
  beforeAll(() => {
    // The bridge starts once for the whole page (main.tsx); start it once here too, so each
    // test below doesn't stack up a duplicate listener.
    void initIOSNativeBridge(async () => ({ links: nativeQueue.splice(0) }))
  })

  it('tells native which vault this window has open, so a link naming a vault comes to its window', async () => {
    const deps = makeDeps()
    const { rerender } = renderHook((props: { vaultId: string }) => useIosNavigationLinks({ ...deps, vaultId: props.vaultId }), { initialProps: { vaultId: 'vault_here' } })
    await waitFor(() => expect(setOpenVault).toHaveBeenLastCalledWith({ vaultId: 'vault_here' }))
    rerender({ vaultId: 'vault_next' })
    await waitFor(() => expect(setOpenVault).toHaveBeenLastCalledWith({ vaultId: 'vault_next' }))
  })

  it('finishes an older open-vault report before a newer one, so the older vault is not last', async () => {
    let releaseFirst: (() => void) | undefined
    const finished: string[] = []
    setOpenVault.mockImplementation((options: { vaultId: string }) => new Promise((resolve) => {
      if (options.vaultId === 'vault_here' && !releaseFirst) {
        releaseFirst = () => {
          finished.push(options.vaultId)
          resolve({ ok: true })
        }
        return
      }
      finished.push(options.vaultId)
      resolve({ ok: true })
    }))
    try {
      const deps = makeDeps()
      const { rerender } = renderHook((props: { vaultId: string }) => useIosNavigationLinks({ ...deps, vaultId: props.vaultId }), { initialProps: { vaultId: 'vault_here' } })
      await waitFor(() => expect(setOpenVault).toHaveBeenCalledWith({ vaultId: 'vault_here' }))
      rerender({ vaultId: 'vault_next' })
      await act(async () => { await Promise.resolve() })
      expect(finished).toEqual([])
      expect(releaseFirst).toBeTypeOf('function')
      await act(async () => { releaseFirst?.() })
      await waitFor(() => expect(finished).toEqual(['vault_here', 'vault_next']))
    } finally {
      setOpenVault.mockImplementation(async () => ({ ok: true }))
    }
  })

  it('opens Today Tasks for a deep link received while mounted', async () => {
    const deps = makeDeps()
    renderHook(() => useIosNavigationLinks(deps))

    dispatchDeepLink('poutine://tasks?filter=today')

    await waitFor(() => expect(deps.openTasksList).toHaveBeenCalledOnce())
    expect(deps.setTaskListFilters).toHaveBeenCalledWith({ ...defaultTaskListFilters, mode: 'today' })
  })

  it('delivers a cold-launch link received before the hook mounted (buffered by the bridge)', async () => {
    dispatchDeepLink('poutine://tasks?filter=urgent')

    const deps = makeDeps()
    renderHook(() => useIosNavigationLinks(deps))

    await waitFor(() => expect(deps.openTasksList).toHaveBeenCalledOnce())
    expect(deps.setTaskListFilters).toHaveBeenCalledWith({ ...defaultTaskListFilters, priority: 'urgent' })
  })

  it('shows a message instead of crashing for an unrecognized link', async () => {
    const deps = makeDeps()
    renderHook(() => useIosNavigationLinks(deps))

    dispatchDeepLink('poutine://bogus/xyz')

    await waitFor(() => expect(deps.showMessage).toHaveBeenCalledOnce())
    expect(deps.openTasksList).not.toHaveBeenCalled()
  })

  it('unsubscribes on unmount so a later link is not delivered to a stale consumer', async () => {
    const deps = makeDeps()
    const { unmount } = renderHook(() => useIosNavigationLinks(deps))
    // Let the effect's dynamic import settle before unmounting.
    dispatchDeepLink('poutine://tasks?filter=today')
    await waitFor(() => expect(deps.openTasksList).toHaveBeenCalledOnce())

    unmount()
    dispatchDeepLink('poutine://tasks?filter=urgent')

    expect(deps.openTasksList).toHaveBeenCalledOnce()
  })
})
