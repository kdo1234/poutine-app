import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { objectKinds } from '../domain/objectKindConfig'
import { chatContextForObject, repositoryToVaultChat } from '../services/chatVault'
import { buildChatLinkedObjectsModel } from './chatLinkedObjects'
import { formatLocalDate } from '../domain/dateDisplay'
import type { NoteRecord, PersonRecord, ProjectRecord, TaskRecord } from '../domain/types'
import { at } from '../test/at';

const base = {
  createdAt: '2026-05-09T12:00:00.000Z',
  updatedAt: '2026-05-09T12:00:00.000Z',
}

describe('buildChatLinkedObjectsModel', () => {
  const task: TaskRecord = recordWithDefaults('task', {
    ...base,
    id: 'task_one',
    name: 'Follow up',
    status: 'new',
    assignees: [],
    urgent: false,
  })
  const notes: NoteRecord[] = [
    recordWithDefaults('note', { ...base, id: 'note_one', body: 'First note', people: [], sourceChatId: 'chat_current', sourceChatMessageId: 'msg_a', taskId: task.id }),
    recordWithDefaults('note', { ...base, id: 'note_two', body: 'Second note', people: [], sourceChatId: 'chat_current', sourceChatMessageId: 'msg_a', taskId: task.id }),
    recordWithDefaults('note', { ...base, id: 'note_three', body: 'Other message', people: [], sourceChatId: 'chat_current', sourceChatMessageId: 'msg_b' }),
    recordWithDefaults('note', { ...base, id: 'note_other_chat', body: 'Ignore me', people: [], sourceChatId: 'chat_other', sourceChatMessageId: 'msg_a' }),
  ]

  it('groups source notes by chat message and infers deduped tasks', () => {
    const model = buildChatLinkedObjectsModel({
      chatId: 'chat_current',
      notes,
      tasks: [task],
      references: { notes, tasks: [task] },
    })

    expect(at(model.byMessageId, 'msg_a').map((item) => `${item.kind}:${item.id}`)).toEqual([
      'note:note_one',
      'task:task_one',
      'note:note_two',
    ])
    expect(at(model.byMessageId, 'msg_b').map((item) => `${item.kind}:${item.id}`)).toEqual(['note:note_three'])
    expect(at(model.byMessageId, 'msg_a').find((item) => item.kind === 'task')?.sourceNoteId).toBe('note_one')
    expect(at(model.byMessageId, 'msg_a').find((item) => item.id === 'note_one')?.editableText).toBe('First note')
    expect(at(model.byMessageId, 'msg_a').find((item) => item.id === 'task_one')?.editableText).toBe('Follow up')
    expect(model.totalCount).toBe(4)
  })

  it('groups directly captured tasks by chat message', () => {
    const directTask: TaskRecord = {
      ...task,
      id: 'task_direct',
      name: 'Direct task',
      sourceChatId: 'chat_current',
      sourceChatMessageId: 'msg_b',
    }
    const model = buildChatLinkedObjectsModel({
      chatId: 'chat_current',
      notes,
      tasks: [task, directTask],
      references: { notes, tasks: [task, directTask] },
    })

    expect(at(model.byMessageId, 'msg_b').map((item) => `${item.kind}:${item.id}`)).toEqual([
      'note:note_three',
      'task:task_direct',
    ])
    expect(at(model.byMessageId, 'msg_b').find((item) => item.id === 'task_direct')?.sourceNoteId).toBeUndefined()
    expect(model.totalCount).toBe(5)
  })

  it('adds chat context items and ignores unrelated current chat duplicates', () => {
    const person: PersonRecord = recordWithDefaults('person', { ...base, id: 'person_riley', firstName: 'Riley', lastName: 'Ng' })
    const project: ProjectRecord = recordWithDefaults('project', { ...base, id: 'project_alpha', name: 'Alpha', description: '', members: [] })
    const model = buildChatLinkedObjectsModel({
      chatId: 'chat_current',
      notes: [],
      tasks: [task],
      chatContext: {
        personId: person.id,
        projectId: project.id,
        taskId: task.id,
        chatId: 'chat_current',
        date: '2026-05-09',
        mode: 'extract_tasks',
      },
      references: {
        people: [person],
        projects: [project],
        tasks: [task],
      },
    })

    expect(model.contextItems.map((item) => `${item.kind}:${item.id}:${item.title}`)).toEqual([
      'person:person_riley:Riley Ng',
      'project:project_alpha:Alpha',
      'task:task_one:Follow up',
      `day:2026-05-09:${formatLocalDate('2026-05-09', 'compactWeekdayDate')}`,
    ])
    expect(model.totalCount).toBe(4)
  })

  it.each(objectKinds)('lists a %s named only in the chat context', (kind) => {
    const id = `${kind}_123`
    const model = { provider: 'ollama', model: 'llama3' } as const
    const context = chatContextForObject(kind, id, model)
    const saved = repositoryToVaultChat('chat_1', { headId: null, messages: [] }, { context }).context
    const linked = buildChatLinkedObjectsModel({ chatId: 'chat_other', notes: [], tasks: [], chatContext: saved })
    expect(linked.contextItems).toEqual([expect.objectContaining({ kind, id, source: 'context' })])
  })
})
