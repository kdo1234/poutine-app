// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { okReport } from '../test/recordFixtures'
import { createInlineQuickAddNote } from './inlineQuickAddNote'

const resolveTypedMentions = vi.hoisted(() => vi.fn())
vi.mock('./personDirectory', () => ({ resolveTypedMentions }))

describe('createInlineQuickAddNote', () => {
  it('adds a resolved @name to the people and cuts it, saves created records first, and opens on ⌘↩', async () => {
    resolveTypedMentions.mockResolvedValueOnce([{ id: 'person_ava', label: 'Ava' }])
    const order: string[] = []
    const saveManyObjectMutations = vi.fn(async () => { order.push('created'); return okReport() })
    const saveObjectMutation = vi.fn(async () => { order.push('note'); return okReport() })
    const openNotePanel = vi.fn()
    const note = await createInlineQuickAddNote('Ask @Ava about seeds\nRows of three', { projectId: 'project_new' }, {
      open: true,
      created: [{ trigger: '^', id: 'project_new', name: 'Garden' }],
    }, { readModel: null, currentUserId: '', saveObjectMutation, saveManyObjectMutations, openNotePanel })
    expect(order).toEqual(['created', 'note'])
    expect(note).toMatchObject({ body: 'Ask about seeds\nRows of three', people: ['person_ava'], projectId: 'project_new' })
    expect(openNotePanel).toHaveBeenCalledWith(note?.id)
  })
})
