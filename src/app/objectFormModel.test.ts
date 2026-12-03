import { afterEach, describe, expect, it } from 'vitest'
import { objectSchemas } from '../domain/objectSchemas'
import type { ObjectKind } from '../domain/types'
import { kindFieldProblems, kindFormDraft, kindFormErrors } from './objectFormModel'

const restore: Array<() => void> = []
afterEach(() => { while (restore.length) restore.pop()?.() })

function showError(kind: ObjectKind, key: string) {
  const field = objectSchemas[kind].fields.find((candidate) => candidate.key === key)
  if (!field) throw new Error(`no field ${key}`)
  const before = field.ui
  field.ui = { ...field.ui, showError: true }
  restore.push(() => { field.ui = before })
}

const shown = (_key: string, message: string) => message

describe('kindFormDraft', () => {
  it('a machine field shows the record value and ignores a planted draft', () => {
    const record = { id: 'routine_1', enabledAt: '2026-06-01T00:00:00.000Z', name: 'Saved' }
    const draft = kindFormDraft('routine', record, (_id, key) => (key === 'enabledAt' ? 'planted' : key === 'name' ? 'Typed' : ''))
    expect(draft.enabledAt).toBe('2026-06-01T00:00:00.000Z')
    expect(draft.name).toBe('Typed')
  })

  it('completedAt shows date-only', () => {
    const record = { id: 'task_1', completedAt: '2026-06-01T13:45:00.000Z' }
    expect(kindFormDraft('task', record, (_id, _key, fallback) => fallback).completedAt).toBe('2026-06-01')
  })
})

/**
 * Explicit, not computed: the fields whose error a form shows. Each matches what the hand-written panel at
 * cfg-stage-E-green showed (its `fieldErrors.<key>` lines). Task: name, status, due date, completed date, project and
 * transcript showed theirs; the parent task's blocked message comes from its own widget. Paper and transcript
 * panels showed the validated date, name and project (transcript also task). Project is still a hand panel.
 */
const showErrorFields = {
  task: ['name', 'status', 'dueDate', 'projectId', 'transcriptId', 'completedAt'],
  card: ['front'],
  report: ['title'],
  paper: ['date', 'name', 'projectId'],
  routine: ['name', 'cron', 'actionType', 'prompt', 'runsOnDeviceId'],
  source: ['name', 'mediaType', 'uri', 'projectId', 'canonicalUri'],
  transcript: ['name', 'date', 'projectId', 'taskId'],
} satisfies Record<string, string[]>

describe('kindFormErrors', () => {
  it.each(Object.entries(showErrorFields))('%s shows errors on exactly its listed fields', (kind, keys) => {
    const shownKeys = objectSchemas[kind as ObjectKind].fields.filter((field) => field.ui.showError).map((field) => field.key)
    expect(shownKeys.toSorted()).toEqual(keys.toSorted())
  })

  it('no other kind shows an error', () => {
    const others = Object.entries(objectSchemas).filter(([kind, schema]) => !Object.hasOwn(showErrorFields, kind) && schema.fields.some((field) => field.ui.showError))
    expect(others.map(([kind]) => kind)).toEqual([])
  })

  it('errors only for showError fields, once shown', () => {
    showError('task', 'name')
    const record = { id: 'task_1' }
    expect(Object.keys(kindFormErrors('task', record, { name: '' }, shown)).sort()).toEqual(showErrorFields.task.toSorted())
    expect(kindFormErrors('task', record, { name: '' }, shown).name).not.toBe('')
    expect(kindFormErrors('task', record, { name: '' }, () => '').name).toBe('')
    expect(kindFormErrors('task', record, { name: 'Fine' }, shown).name).toBe('')
  })

  it('every kind: each field a refused close names (kindFieldProblems) has an error the panel can outline (SAVE-VALID-2)', () => {
    for (const kind of Object.keys(objectSchemas) as ObjectKind[]) {
      const record = { id: `${kind}_1` }
      for (const problem of kindFieldProblems(kind, record, {})) {
        expect(kindFormErrors(kind, record, {}, (_key, message) => message)[problem.field], `${kind}.${problem.field}`).toBe(problem.message)
      }
    }
  })

  it('unpicked reference text is not a format error', () => {
    showError('task', 'projectId')
    expect(kindFormErrors('task', { id: 'task_1' }, { name: 'T', projectId: 'Launch' }, shown).projectId).toBe('')
  })
})

describe('F2 forms', () => {
  it('card front shows its error once touched', () => {
    const record = { id: 'card_1' }
    expect(Object.keys(kindFormErrors('card', record, { front: '' }, shown))).toEqual(['front'])
    expect(kindFormErrors('card', record, { front: '' }, shown).front).not.toBe('')
    expect(kindFormErrors('card', record, { front: '' }, () => '').front).toBe('')
    expect(kindFormErrors('card', record, { front: 'Q' }, shown).front).toBe('')
  })

  it('report title error', () => {
    expect(Object.keys(kindFormErrors('report', { id: 'report_1' }, { title: '' }, shown))).toEqual(['title'])
    expect(kindFormErrors('report', { id: 'report_1' }, { title: 'Run' }, shown).title).toBe('')
    expect(kindFormErrors('report', { id: 'report_1' }, { title: 'x'.repeat(2000) }, (_key, message) => `shown:${message}`).title).toMatch(/^shown:/u)
  })
})

describe('kindFieldProblems (SAVE-VALID)', () => {
  const task = { id: 'task_1', createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z', status: 'new' }

  it('an empty task name is one problem with its field, label and message; a letter clears it', () => {
    expect(kindFieldProblems('task', task, { name: '' })).toEqual([{ field: 'name', label: 'Name', message: 'Name must not be empty.' }])
    expect(kindFieldProblems('task', task, { name: 'A' })).toEqual([])
  })

  it('agrees with the form\'s own error for the field', () => {
    expect(kindFormErrors('task', task, { name: '' }, shown).name).toBe('Name must not be empty.')
  })

  it('a reference holding typed text nobody picked says to pick one, and a hidden field is never named', () => {
    const problems = kindFieldProblems('task', task, { name: 'A', projectId: 'Apollo' })
    expect(problems).toEqual([{ field: 'projectId', label: expect.any(String), message: 'Pick a project from the list for "Apollo".' }])
    expect(kindFieldProblems('task', { id: 'task_1' }, { name: 'A' }).map((problem) => problem.field)).not.toContain('createdAt')
  })
})
