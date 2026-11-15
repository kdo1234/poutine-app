import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import { nodeTestIndex } from '../../test/readModelTestDb'
import { taskRecordFixture } from '../../test/recordFixtures'
import { ReadModelTestProvider } from '../../test/readModelTestClient'
import { viewListRows } from '../../services/readModel/client/typedReads'
import { useListRows, useLookup, useObjectRecord, useReadModelQueries } from './hooks'
import { useReadModelView } from './useReadModelView'
import type { ListQueryInput } from '../../services/readModel/types'
import { at } from '../../test/at';

// READ-7: the read-model hooks over the window's client — first load, live updates from
// index writes, keeping the previous answer while a changed question loads, and the
// tracked render-time view.

function seededIndex() {
  const index = nodeTestIndex({ vaultId: 'vault_hooks' })
  index.indexWorkspaceDelta({
    root: '',
    objects: [
      taskRecordFixture({ id: 'task_alpha', name: 'Alpha review', updatedAt: '2026-09-01T00:00:00.000Z' }),
      taskRecordFixture({ id: 'task_beta', name: 'Beta plan', updatedAt: '2026-09-02T00:00:00.000Z' }),
    ],
  })
  return index
}

function wrapperFor(index: ReturnType<typeof nodeTestIndex> | null) {
  return ({ children }: { children: ReactNode }) => <ReadModelTestProvider index={index} vaultId="vault_hooks">{children}</ReadModelTestProvider>
}

const taskList = (search: string): ListQueryInput<'task'> => ({ kind: 'task', search, filters: { archive: 'active' }, sort: [{ field: 'updatedAt', direction: 'desc' }], page: { limit: 10, offset: 0 } })

describe('read-model hooks (READ-7)', () => {
  it('loads a list page, then follows index writes', async () => {
    const index = seededIndex()
    const { result } = renderHook(() => useListRows(taskList('')), { wrapper: wrapperFor(index) })
    expect(result.current.status).toBe('loading')
    await waitFor(() => expect(result.current.status).toBe('success'))
    expect(result.current.data?.rows.map((row) => row.id)).toEqual(['task_beta', 'task_alpha'])
    expect(result.current.data?.totalCount).toBe(2)

    act(() => {
      index.indexWorkspaceDelta({ root: '', objects: [taskRecordFixture({ id: 'task_gamma', name: 'Gamma', updatedAt: '2026-09-03T00:00:00.000Z' })] })
    })
    await waitFor(() => expect(result.current.data?.totalCount).toBe(3))
    expect(at(result.current.data?.rows ?? [], 0).id).toBe('task_gamma')
  })

  it('keeps showing the previous page while a changed search loads (no empty flash)', async () => {
    const index = seededIndex()
    const { result, rerender } = renderHook(({ search }) => useListRows(taskList(search)), { wrapper: wrapperFor(index), initialProps: { search: '' } })
    await waitFor(() => expect(result.current.status).toBe('success'))
    rerender({ search: 'alpha' })
    expect(result.current.isPlaceholder).toBe(true)
    expect(result.current.data?.totalCount).toBe(2)
    await waitFor(() => expect(result.current.isPlaceholder).toBe(false))
    expect(result.current.data?.rows.map((row) => row.id)).toEqual(['task_alpha'])
  })

  it('never shows another object\'s record while a different id loads', async () => {
    const index = seededIndex()
    const { result, rerender } = renderHook(({ id }) => useObjectRecord('task', id), { wrapper: wrapperFor(index), initialProps: { id: 'task_alpha' } })
    await waitFor(() => expect(result.current.data?.id).toBe('task_alpha'))
    rerender({ id: 'task_beta' })
    expect(result.current.data).toBeUndefined()
    await waitFor(() => expect(result.current.data?.id).toBe('task_beta'))
    rerender({ id: 'task_missing' })
    await waitFor(() => expect(result.current.data).toBeNull())
  })

  it('reports an unavailable read model as an error (no index loaded)', async () => {
    const { result } = renderHook(() => useLookup('personRoster', {}), { wrapper: wrapperFor(null) })
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.data).toBeUndefined()
  })

  it('answers a set of questions in request order', async () => {
    const index = seededIndex()
    const { result } = renderHook(() => useReadModelQueries([
      { op: 'listRows', args: { input: taskList('beta') } },
      { op: 'existingObjectIds', args: { kind: 'task', ids: ['task_alpha', 'task_nope'] } },
    ]), { wrapper: wrapperFor(index) })
    await waitFor(() => expect(result.current.every((entry) => entry.status === 'success')).toBe(true))
    expect((at(result.current, 0).data as { totalCount: number }).totalCount).toBe(1)
    expect(at(result.current, 1).data).toEqual(['task_alpha'])
  })

  it('the tracked view answers after the first load, re-renders on writes, and changes identity with its answers', async () => {
    const index = seededIndex()
    const views: unknown[] = []
    const { result } = renderHook(() => {
      const view = useReadModelView()
      views.push(view)
      return viewListRows(view, taskList(''))?.totalCount
    }, { wrapper: wrapperFor(index) })
    expect(result.current).toBeUndefined()
    await waitFor(() => expect(result.current).toBe(2))
    const answeredView = views[views.length - 1]
    act(() => {
      index.indexWorkspaceDelta({ root: '', objects: [taskRecordFixture({ id: 'task_delta', name: 'Delta' })] })
    })
    await waitFor(() => expect(result.current).toBe(3))
    expect(views[views.length - 1]).not.toBe(answeredView)
  })

  it('the tracked view keeps a list\'s previous answer while its changed question loads', async () => {
    const index = seededIndex()
    const { result, rerender } = renderHook(({ search }) => viewListRows(useReadModelView(), taskList(search))?.totalCount, { wrapper: wrapperFor(index), initialProps: { search: '' } })
    await waitFor(() => expect(result.current).toBe(2))
    rerender({ search: 'beta' })
    expect(result.current).toBe(2)
    await waitFor(() => expect(result.current).toBe(1))
  })
})
