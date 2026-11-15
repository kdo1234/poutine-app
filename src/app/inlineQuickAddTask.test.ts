// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { taskCreatedNotice } from '../domain/appNotices'
import { createInlineQuickAddTask } from './inlineQuickAddTask'
import { okReport, quickEntryFailedReport } from '../test/recordFixtures'
import { at } from '../test/at';

const resolveTypedMentions = vi.hoisted(() => vi.fn())
vi.mock('./personDirectory', () => ({ resolveTypedMentions }))

describe('createInlineQuickAddTask', () => {
  it('assigns an unpicked @name that resolves to one person and cuts it; others stay text', async () => {
    resolveTypedMentions.mockResolvedValueOnce([
      { id: 'person_ava', label: 'Ava' },
      // Several people match: never a first-match guess, even with an id beside the ambiguity.
      { id: 'person_bea_1', label: 'Bea', ambiguousIds: ['person_bea_1', 'person_bea_2'] },
    ])
    const createWorkspaceTask = vi.fn(async () => {})
    await createInlineQuickAddTask('Call @Ava and @Bea', { projectId: 'project_house', assignees: ['person_me'] }, { notShownHere: true }, {
      readModel: null, currentUserId: 'person_me', createWorkspaceTask, saveManyObjectMutations: vi.fn(),
    })
    expect(resolveTypedMentions).toHaveBeenCalledWith(null, ['Ava', 'Bea'], { currentUserId: 'person_me' })
    expect(createWorkspaceTask).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Call and @Bea', projectId: 'project_house', assignees: ['person_me', 'person_ava'] }),
      { focus: false, notShownHere: true },
    )
  })

  it('does not resolve an @name whose chip was removed', async () => {
    resolveTypedMentions.mockClear()
    const createWorkspaceTask = vi.fn(async () => {})
    await createInlineQuickAddTask('Call @Ava', {}, { ignoredTokens: ['person:@ava'] }, { readModel: null, currentUserId: '', createWorkspaceTask, saveManyObjectMutations: vi.fn() })
    expect(resolveTypedMentions).not.toHaveBeenCalled()
    expect(createWorkspaceTask).toHaveBeenCalledWith(expect.objectContaining({ name: 'Call @Ava' }), { focus: false })
  })
})

describe('createInlineQuickAddTask created records', () => {
  it('saves a created person before the task that is assigned to it', async () => {
    const order: string[] = []
    const saveManyObjectMutations = vi.fn(async (request: { mutations: Array<{ kind: string; object: { id: string; firstName?: string; lastName?: string } }> }) => {
      order.push(`many:${request.mutations.map((mutation) => mutation.kind).join(',')}`)
      return okReport()
    })
    const createWorkspaceTask = vi.fn(async () => { order.push('task') })
    await createInlineQuickAddTask('Call', { assignees: ['person_new'] }, { created: [{ kind: 'person', id: 'person_new', name: 'Ava Doe' }] }, {
      readModel: null, currentUserId: '', createWorkspaceTask, saveManyObjectMutations: saveManyObjectMutations as never,
    })
    expect(order).toEqual(['many:person', 'task'])
    expect(at(at(at(saveManyObjectMutations.mock.calls, 0), 0).mutations, 0).object).toMatchObject({ id: 'person_new', firstName: 'Ava', lastName: 'Doe' })
  })

  it('saves no task when the created record could not be saved', async () => {
    const createWorkspaceTask = vi.fn(async () => {})
    const failed = quickEntryFailedReport('disk full')
    await expect(createInlineQuickAddTask('Call', {}, { created: [{ kind: 'project', id: 'project_new', name: 'Garden' }] }, {
      readModel: null, currentUserId: '', createWorkspaceTask, saveManyObjectMutations: vi.fn(async () => failed) as never,
    })).rejects.toThrow()
    expect(createWorkspaceTask).not.toHaveBeenCalled()
  })
})

describe('taskCreatedNotice', () => {
  it('says when the task is not in the list it was typed into', () => {
    expect(taskCreatedNotice({ id: 'task_a', name: 'Buy milk' })).toMatchObject({ title: 'Created', message: 'Buy milk' })
    expect(taskCreatedNotice({ id: 'task_a', name: 'Buy milk' }, { notShownHere: true })).toMatchObject({ title: 'Created, not shown in this list', message: 'Buy milk · not shown in this list' })
  })
})
