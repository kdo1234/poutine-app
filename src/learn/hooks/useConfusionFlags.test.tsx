import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { WorkspaceInnerProvider } from '../../app/contexts/WorkspaceContextHooks'
import { RecordActionsInnerProvider } from '../../app/contexts/RecordActionsContextHooks'
import type { WorkspaceApi } from '../../app/contexts/WorkspaceContextTypes'
import type { RecordActionsApi } from '../../app/contexts/RecordActionsContextTypes'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { nodeTestIndex } from '../../test/readModelTestDb'
import { ReadModelTestProvider } from '../../test/readModelTestClient'
import { fakeObjectRepository } from '../../test/fakeObjectRepository'
import { CONFUSION_NOTE_ID } from '../domain/confusionNote.ts'
import { useConfusionFlags } from './useConfusionFlags'

function wrapperFor(index: ReturnType<typeof nodeTestIndex> | null, learnSaveConfusionNote = vi.fn(async () => null)) {
  const note = createBlankObjectRecord('note', { id: CONFUSION_NOTE_ID, body: '' })
  const objectRepository = fakeObjectRepository([note])
  return ({ children }: { children: ReactNode }) => (
    <ReadModelTestProvider index={index}>
      <WorkspaceInnerProvider value={{ objectRepository } as unknown as WorkspaceApi}>
        <RecordActionsInnerProvider value={{ learnSaveConfusionNote } as unknown as RecordActionsApi}>{children}</RecordActionsInnerProvider>
      </WorkspaceInnerProvider>
    </ReadModelTestProvider>
  )
}

describe('useConfusionFlags', () => {
  it('becomes ready once the read model confirms the note does not exist', async () => {
    const { result } = renderHook(() => useConfusionFlags(), { wrapper: wrapperFor(nodeTestIndex()) })
    expect(result.current.ready).toBe(false)
    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(result.current.noteId).toBeNull()
  })

  it('loads the note when the read model has it', async () => {
    const index = nodeTestIndex()
    index.indexWorkspaceDelta({ root: '', objects: [createBlankObjectRecord('note', { id: CONFUSION_NOTE_ID, body: '' })] })
    const { result } = renderHook(() => useConfusionFlags(), { wrapper: wrapperFor(index) })
    await waitFor(() => expect(result.current.noteId).toBe(CONFUSION_NOTE_ID))
    expect(result.current.ready).toBe(true)
  })

  it('never becomes ready (so never saves over the note) while the read model cannot answer', async () => {
    const learnSaveConfusionNote = vi.fn(async () => null)
    const { result } = renderHook(() => useConfusionFlags(), { wrapper: wrapperFor(null, learnSaveConfusionNote) })
    // Let the (rejecting) read settle: one macrotask flushes every pending promise hop.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(result.current.ready).toBe(false)
    expect(await result.current.toggle({ conceptId: 'softmax', passage: 'x' } as never)).toBe(false)
    expect(learnSaveConfusionNote).not.toHaveBeenCalled()
  })
})
