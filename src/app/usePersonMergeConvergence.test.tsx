import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReadModelReader } from '../services/readModel/client/types'
import { fakeReadModelReader, testProviderTransport } from '../test/readModelTestClient'
import { testVaultId } from '../test/readModelTestDb'
import { ReadModelProvider } from './readModel/ReadModelContext'
import { usePersonMergeConvergence, type UsePersonMergeConvergenceDeps } from './usePersonMergeConvergence'

const runner = vi.hoisted(() => ({ runPersonMergeConvergenceForVault: vi.fn<(...args: unknown[]) => Promise<void>>() }))
vi.mock('./personMergeConvergence', () => runner)
vi.mock('./emailBornPersonIds', () => ({ preloadEmailBornPersonIds: () => Promise.resolve() }))
const redirect = vi.hoisted(() => ({ currentUserAfterPersonMerges: vi.fn<(...args: unknown[]) => Promise<string>>(async () => '') }))
vi.mock('./personCurrentUserRedirect', () => redirect)

/** A read model: people share alex@ (never a reason to run anything, FR69), `stale` lists objects
 *  still naming a merged-away id; every read rejects as unavailable once closed. */
function readModel(stale = [{ mergedId: 'person_b', personId: 'person_a' }]) {
  const state = { closed: false, stale }
  const staleMergedPersonIds = vi.fn(() => (state.closed ? undefined : state.stale))
  return { state, staleMergedPersonIds, reader: fakeReadModelReader({ staleMergedPersonIds }) }
}

function deps(reader: ReadModelReader): UsePersonMergeConvergenceDeps {
  return {
    workspaceReady: true,
    vaultPath: '/vault',
    readModel: reader,
    objectRepository: {} as UsePersonMergeConvergenceDeps['objectRepository'],
    saveManyObjectMutations: vi.fn(),
    currentUserId: '',
    persistCurrentUserId: vi.fn(() => Promise.resolve()),
    personExists: () => true,
  }
}

let transport: ReturnType<typeof testProviderTransport>
function wrapper({ children }: { children: ReactNode }) {
  return <ReadModelProvider primaryVaultId={testVaultId} transport={transport}>{children}</ReadModelProvider>
}

const rejections: unknown[] = []
const onRejection = (reason: unknown) => { rejections.push(reason) }
beforeEach(() => {
  rejections.length = 0
  transport = testProviderTransport({})
  runner.runPersonMergeConvergenceForVault.mockReset()
  redirect.currentUserAfterPersonMerges.mockReset().mockResolvedValue('')
  process.on('unhandledRejection', onRejection)
})
afterEach(() => {
  process.off('unhandledRejection', onRejection)
  transport.dispose()
})

describe('usePersonMergeConvergence', () => {
  it('never merges people who share an address: one convergence run on open, none on later changes without a merged-away reference', async () => {
    const model = readModel([])
    runner.runPersonMergeConvergenceForVault.mockImplementation(() => Promise.resolve())
    renderHook(() => usePersonMergeConvergence(deps(model.reader)), { wrapper })
    await waitFor(() => expect(runner.runPersonMergeConvergenceForVault).toHaveBeenCalledTimes(1))
    act(() => transport.notifyChanged(testVaultId, [{ kind: 'person', id: 'person_c' }]))
    await waitFor(() => expect(model.staleMergedPersonIds).toHaveBeenCalledTimes(2))
    await act(async () => undefined)
    expect(runner.runPersonMergeConvergenceForVault).toHaveBeenCalledTimes(1)
  })

  it('re-checks the changed index after a running pass, with the newest read model', async () => {
    let finishFirst = () => {}
    runner.runPersonMergeConvergenceForVault
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finishFirst = resolve }))
      .mockImplementation(() => Promise.resolve())
    const first = readModel()
    const second = readModel()
    const hook = renderHook((props: { reader: ReadModelReader }) => usePersonMergeConvergence(deps(props.reader)), { initialProps: { reader: first.reader }, wrapper })
    await waitFor(() => expect(runner.runPersonMergeConvergenceForVault).toHaveBeenCalledTimes(1))
    expect(runner.runPersonMergeConvergenceForVault.mock.calls[0]?.[1]).toBe(first.reader)

    // The index changes while the merge runs (a reindex); the first read model is gone.
    first.state.closed = true
    hook.rerender({ reader: second.reader })
    act(() => transport.notifyChanged(testVaultId, [{ kind: '*' }]))
    finishFirst()

    await waitFor(() => expect(runner.runPersonMergeConvergenceForVault).toHaveBeenCalledTimes(2))
    expect(runner.runPersonMergeConvergenceForVault.mock.calls[1]?.[1]).toBe(second.reader)
    expect(first.staleMergedPersonIds).toHaveBeenCalledTimes(1)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rejections).toEqual([])
  })

  it('re-runs the stale-reference check on a change event for its vault only', async () => {
    const model = readModel()
    runner.runPersonMergeConvergenceForVault.mockImplementation(() => Promise.resolve())
    renderHook(() => usePersonMergeConvergence(deps(model.reader)), { wrapper })
    await waitFor(() => expect(model.staleMergedPersonIds).toHaveBeenCalledTimes(1))

    act(() => transport.notifyChanged('vault_other', [{ kind: 'person' }]))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(model.staleMergedPersonIds).toHaveBeenCalledTimes(1)

    act(() => transport.notifyChanged(testVaultId, [{ kind: 'person', id: 'person_a' }]))
    await waitFor(() => expect(model.staleMergedPersonIds).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(runner.runPersonMergeConvergenceForVault).toHaveBeenCalledTimes(2))
  })

  it('does not retry a failed pass until the stale references change', async () => {
    const model = readModel()
    runner.runPersonMergeConvergenceForVault.mockRejectedValue(new Error('disk full'))
    renderHook(() => usePersonMergeConvergence(deps(model.reader)), { wrapper })
    await waitFor(() => expect(runner.runPersonMergeConvergenceForVault).toHaveBeenCalledTimes(1))
    act(() => transport.notifyChanged(testVaultId, [{ kind: 'task' }]))
    await waitFor(() => expect(model.staleMergedPersonIds).toHaveBeenCalledTimes(2))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(runner.runPersonMergeConvergenceForVault).toHaveBeenCalledTimes(1)
    expect(rejections).toEqual([])
  })

  it('moves the current user to its survivor', async () => {
    const model = readModel()
    redirect.currentUserAfterPersonMerges.mockResolvedValue('person_new')
    const persistCurrentUserId = vi.fn(() => Promise.resolve())
    const personExists = () => false
    renderHook(() => usePersonMergeConvergence({ ...deps(model.reader), currentUserId: 'person_me', personExists, persistCurrentUserId }), { wrapper })
    await waitFor(() => expect(persistCurrentUserId).toHaveBeenCalledWith('person_new'))
    expect(redirect.currentUserAfterPersonMerges).toHaveBeenCalledWith('person_me', model.reader, personExists)
  })

  // Wave 7 (iPhone): the current-user redirect read ran unguarded in the effect; on a
  // replaced (closed) index the read failed, React unmounted the whole tree and the app
  // went blank after entering a person's email.
  it('does not throw or reject when the read model fails the current-user redirect read', async () => {
    const closed = readModel()
    closed.state.closed = true
    redirect.currentUserAfterPersonMerges.mockRejectedValue(new Error('planted lookup failure'))
    const persistCurrentUserId = vi.fn(() => Promise.resolve())
    expect(() => renderHook(() => usePersonMergeConvergence({ ...deps(closed.reader), currentUserId: 'person_me', personExists: () => false, persistCurrentUserId }), { wrapper })).not.toThrow()
    await waitFor(() => expect(closed.staleMergedPersonIds).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(persistCurrentUserId).not.toHaveBeenCalled()
    expect(rejections).toEqual([])
  })

  it('does not reject when the read model fails the stale-reference check', async () => {
    const closed = readModel()
    closed.state.closed = true
    renderHook(() => usePersonMergeConvergence(deps(closed.reader)), { wrapper })
    await waitFor(() => expect(closed.staleMergedPersonIds).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rejections).toEqual([])
    expect(runner.runPersonMergeConvergenceForVault).not.toHaveBeenCalled()
  })

  it('reads nothing without a read model', async () => {
    renderHook(() => usePersonMergeConvergence({ ...deps(readModel().reader), readModel: null }), { wrapper })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(redirect.currentUserAfterPersonMerges).not.toHaveBeenCalled()
  })
})
