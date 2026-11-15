import { afterEach, describe, expect, it } from 'vitest'
import { chatToolCatalog } from '../domain/chatToolDefinitions'
import { goldenRecord } from '../domain/golden/goldenSamples'
import type { WorkspaceQueryTools } from '../domain/workspaceQueryTools'
import { executeChatTool } from './chatToolRun'
import { registerChatToolVault } from './chatToolWrite'
import type { WorkspaceObject } from '../domain/types'

const queryTools = {} as WorkspaceQueryTools

afterEach(() => registerChatToolVault(null))

async function read(object: WorkspaceObject): Promise<Record<string, unknown>> {
  registerChatToolVault({ loadObject: async () => object, saveObject: async () => undefined, deleteObject: async () => undefined, searchVault: async () => [], listRows: async () => null })
  return Object.fromEntries(Object.entries(await executeChatTool(queryTools, 'read_object', { id: object.id }) as object))
}

describe('read_object (A3a)', () => {
  it('returns every line of a note, including lines that name scheduler words, under the note\'s own title', async () => {
    const result = await read(goldenRecord('note', { body: 'Budget plan\n\nThe scheduler lapses at noon\nfsrs review at 9' }))
    expect(String(result.body)).toContain('The scheduler lapses at noon')
    expect(String(result.body)).toContain('fsrs review at 9')
    expect(result.title).toBe('Budget plan')
  })

  it('returns a card\'s front and back, a task\'s status, and a source\'s name, with a title that is not the id', async () => {
    const card = await read(goldenRecord('card'))
    expect(card.fields).toMatchObject({ front: 'front alpha', back: 'back alpha' })
    expect(card.title).not.toBe(card.id)
    const task = await read(goldenRecord('task'))
    expect(task.fields).toHaveProperty('status')
    expect(task.title).toBe('name alpha')
  })

  it('leaves out the row\'s own fields, the review log, whole tables and row lists', async () => {
    const card = await read(goldenRecord('card'))
    expect(card.fields).toMatchObject({ front: 'front alpha' })
    for (const hidden of ['id', 'createdAt', 'updatedAt', 'reviewLog']) expect(card.fields).not.toHaveProperty(hidden)
    const paper = await read(goldenRecord('paper'))
    expect(paper.fields).not.toHaveProperty('rows')
    const person = await read(goldenRecord('person'))
    expect(person.fields).not.toHaveProperty('external')
  })
})

describe('the calendar kinds text (A3a)', () => {
  it('names the four calendar kinds in every tool that takes a kind', () => {
    const texts = JSON.stringify(chatToolCatalog())
    expect(texts).toContain('a task, note, transcript, or paper date')
    expect(texts).not.toContain('a task, transcript, or paper date')
  })
})

describe('read_object returns the visible fields (C6, decision 19)', () => {
  it('read_object returns a task\'s status and dueDate with its name as the title, and a card\'s front and back without fsrsState', async () => {
    const task = await read(goldenRecord('task'))
    expect(task.fields).toHaveProperty('status')
    expect(task.fields).toHaveProperty('dueDate')
    expect(task.title).toBe('name alpha')
    const card = await read(goldenRecord('card'))
    expect(card.fields).toMatchObject({ front: 'front alpha', back: 'back alpha' })
    expect(card.fields).not.toHaveProperty('fsrsState')
  })

  it('read_object returns a study\'s notebook as the body, and a routine\'s cron and prompt', async () => {
    const study = await read(goldenRecord('study', { notebook: 'Chapter one' }))
    expect(study.body).toBe('Chapter one')
    expect(study.fields).not.toHaveProperty('notebook')
    const routine = await read(goldenRecord('routine'))
    expect(routine.fields).toHaveProperty('cron')
    expect(routine.fields).toHaveProperty('prompt')
  })
})
