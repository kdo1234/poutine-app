import { afterEach, describe, expect, it } from 'vitest'
import type { DeviceClass } from './deviceClass'
import { selectFormFields, withFormLabel } from './objectFormFields'
import { objectSchemas, type ObjectFieldSchema } from './objectSchemas'
import { evaluateFieldCondition } from './ruleExpression'
import type { ObjectKind } from './types'

const today = '2026-06-01'

/** A kind's form as the `label: control` rows the F cards state. */
export function formRows(kind: ObjectKind, values: Readonly<Record<string, unknown>>, device: DeviceClass): string[] {
  return selectFormFields(kind, { values, device, today }).map((field) => {
    const shown = withFormLabel(field)
    const format = field.format === 'recurrence' || field.format === 'cron' ? 'recurrence' : field.ui.control
    return `${shown.label}: ${field.ui.widget ? `widget:${field.ui.widget}` : format}`
  })
}

const touched: Array<() => void> = []
afterEach(() => { while (touched.length) touched.pop()?.() })

/** Sets keys on a real field's `ui` for one test, restoring them after. */
function withUi(kind: ObjectKind, key: string, patch: Partial<ObjectFieldSchema['ui']>) {
  const field = objectSchemas[kind].fields.find((candidate) => candidate.key === key)
  if (!field) throw new Error(`no field ${key}`)
  const before = { ...field.ui }
  Object.assign(field.ui, patch)
  touched.push(() => { field.ui = before })
}

describe('selectFormFields', () => {
  it('draws slots in order, then by order', () => {
    const fields = selectFormFields('task', { values: {}, device: 'mac', today })
    expect(fields.length).toBeGreaterThan(2)
    const slotRank = (field: ObjectFieldSchema) => ['location', 'title', 'body', 'after'].indexOf(field.ui.slot ?? 'body')
    const ranked = fields.map((field) => [slotRank(field), field.ui.order])
    expect(ranked).toEqual([...ranked].sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0) || (a[1] ?? 0) - (b[1] ?? 0)))
    withUi('task', 'urgent', { slot: 'location' })
    expect(selectFormFields('task', { values: {}, device: 'mac', today })[0]?.key).toBe('urgent')
  })

  it('showWhen truth table', () => {
    const done = "record.status == 'done'"
    expect(evaluateFieldCondition(done, { status: 'open' }, today)).toBe(false)
    expect(evaluateFieldCondition(done, { status: 'done' }, today)).toBe(true)
    const next = 'has(record.recurrence) && has(record.recurrenceSuccessorDate)'
    expect(evaluateFieldCondition(next, { recurrence: 'daily', recurrenceSuccessorDate: '' }, today)).toBe(false)
    expect(evaluateFieldCondition(next, { recurrence: 'daily', recurrenceSuccessorDate: '2026-11-02' }, today)).toBe(true)
    expect(evaluateFieldCondition(next, { recurrence: '   ', recurrenceSuccessorDate: '2026-11-02' }, today)).toBe(false)
    expect(evaluateFieldCondition('record.dueDate < today', { dueDate: '2026-05-01' }, today)).toBe(true)
  })

  it('hidden keeps its draft: it only chooses fields and never reads or writes values', () => {
    withUi('task', 'completedAt', { showWhen: "record.status == 'done'" })
    const values = Object.freeze({ status: 'open', completedAt: '2026-06-01' })
    const keys = selectFormFields('task', { values, device: 'mac', today }).map((field) => field.key)
    expect(keys).not.toContain('completedAt')
    expect(values).toEqual({ status: 'open', completedAt: '2026-06-01' })
    expect(selectFormFields('task', { values: { status: 'done' }, device: 'mac', today }).map((field) => field.key)).toContain('completedAt')
  })

  it('platforms maps mac and windows to desktop', () => {
    withUi('task', 'urgent', { platforms: ['desktop'] })
    const has = (device: DeviceClass) => selectFormFields('task', { values: {}, device, today }).some((field) => field.key === 'urgent')
    expect([has('mac'), has('windows'), has('ipad'), has('iphone')]).toEqual([true, true, false, false])
    withUi('task', 'urgent', { platforms: ['ipad', 'iphone'] })
    expect([has('mac'), has('ipad'), has('iphone')]).toEqual([false, true, true])
  })

  it('hiddenFields and slots filter', () => {
    withUi('task', 'urgent', { slot: 'after' })
    const keys = (input: { slots?: readonly ('location' | 'title' | 'body' | 'after')[]; hiddenFields?: readonly string[] }) => selectFormFields('task', { values: {}, device: 'mac', today, ...input }).map((field) => field.key)
    expect(keys({ slots: ['after'] })).toContain('urgent')
    expect(keys({ slots: ['body'] })).not.toContain('urgent')
    expect(keys({ hiddenFields: ['urgent', 'name'] })).not.toContain('urgent')
    expect(keys({ hiddenFields: ['urgent', 'name'] })).not.toContain('name')
    expect(keys({}).indexOf('urgent')).toBeGreaterThan(keys({}).indexOf('recurrence'))
  })

  it('never draws a panelHidden field, base fields included', () => {
    const keys = selectFormFields('task', { values: {}, device: 'mac', today }).map((field) => field.key)
    expect(keys).toContain('name')
    for (const hidden of ['id', 'createdAt', 'updatedAt', 'pinned', 'archived', 'sequence', 'sourceId']) expect(keys).not.toContain(hidden)
  })
})

describe('report, study and card forms (F2)', () => {
  const rows: Record<string, string[]> = {
    report: ['Report title: text'],
    study: ['Slug: text', 'State: select', 'Known: checkbox', 'Started: datetime', 'Done: datetime', 'Up next since: datetime', 'Read later: checkbox'],
    card: ['Card front: textarea', 'Card back: textarea', 'Due: date', 'Suspended: checkbox', 'Tags: tag-list', 'Buried until: date', 'Source anchor: text'],
  }
  for (const device of ['mac', 'ipad', 'iphone'] as const) {
    for (const kind of ['report', 'study', 'card'] as const) {
      it(`${kind} form rows on ${device}`, () => {
        expect(formRows(kind, {}, device)).toEqual(rows[kind])
      })
    }
  }
})

describe('team and source forms (F3)', () => {
  const rows: Record<string, string[]> = {
    team: ['Name: text', 'Description: textarea', 'Members: reference-list', 'Leads: reference-list', 'Sub-teams: widget:teamSubteams'],
    source: ['Project: widget:projectLocation', 'Source Name: text', 'Media type: select', 'URI: text', 'Original link: text'],
  }
  for (const device of ['mac', 'ipad', 'iphone'] as const) {
    for (const kind of ['team', 'source'] as const) {
      it(`${kind} form rows on ${device}`, () => {
        expect(formRows(kind, {}, device)).toEqual(rows[kind])
      })
    }
  }
})

describe('person form (F4)', () => {
  for (const device of ['mac', 'ipad', 'iphone'] as const) {
    it(`person form rows on ${device}`, () => {
      expect(formRows('person', {}, device)).toEqual(['First: text', 'Last: text', 'Favorite: checkbox', 'Contact: widget:personContact'])
    })
  }
})

describe('routine form (F5)', () => {
  const rows = ['Routine name: text', 'When: recurrence', 'Action: select', 'Prompt: textarea', 'Runs on device: widget:routineRunsOn', 'Model provider: widget:routineModel', 'If the device that runs it was asleep: select', 'Writes: select']
  for (const device of ['mac', 'ipad'] as const) {
    it(`routine form rows on ${device}`, () => {
      expect(formRows('routine', {}, device)).toEqual(rows)
    })
  }
})

describe('project form (F6)', () => {
  for (const device of ['mac', 'ipad', 'iphone'] as const) {
    it(`project form rows on ${device}`, () => {
      expect(formRows('project', {}, device)).toEqual([
        'Parent project: widget:parentProjectLocation', 'Name: text', 'Description: textarea', 'Favorite: checkbox', 'Owner: reference', 'Members: reference-list',
      ])
    })
  }
})

describe('paper and transcript forms (F8)', () => {
  const paperRows = ['Project: widget:projectLocation', 'Paper Name: text', 'Date: date', 'Layout: select', 'Linked task: widget:linkedObject', 'Participants: widget:readOnlyPeople']
  const withoutLayout = paperRows.filter((row) => !row.startsWith('Layout'))
  const transcriptRows = ['Project: widget:projectLocation', 'Transcript Name: text', 'Date: date', 'Task: reference', 'Participants: reference-list']
  for (const device of ['mac', 'ipad'] as const) {
    it(`paper form rows on ${device}`, () => {
      expect(formRows('paper', { rows: [] }, device)).toEqual(paperRows)
      expect(formRows('paper', { rows: [{}] }, device)).toEqual(withoutLayout)
    })
  }
  it('paper form rows on iphone', () => {
    expect(formRows('paper', { rows: [] }, 'iphone')).toEqual(withoutLayout)
  })
  for (const device of ['mac', 'ipad', 'iphone'] as const) {
    it(`transcript form rows on ${device}`, () => {
      expect(formRows('transcript', {}, device)).toEqual(transcriptRows)
    })
  }
})

describe('task form (F7)', () => {
  const base = ['Project: widget:projectLocation', 'Name: text', 'Status: select', 'Due date: date', 'Urgent: checkbox', 'Recurrence: recurrence', 'Assignees: reference-list', 'Teams: widget:taskTeams', 'Tags: tag-list', 'Parent task: widget:taskParent']
  const withDone = [...base.slice(0, 5), 'Completed: date', ...base.slice(5)]
  for (const device of ['mac', 'ipad', 'iphone'] as const) {
    it(`task form rows on ${device}`, () => {
      expect(formRows('task', { status: 'new' }, device)).toEqual(base)
      expect(formRows('task', { status: 'done' }, device)).toEqual(withDone)
      expect(formRows('task', { status: 'new', transcriptId: 'tr-1' }, device)).toEqual([...base, 'Transcript: reference'])
      expect(formRows('task', { status: 'new', sourceChatId: 'chat_1' }, device)).toEqual([...base.slice(0, 6), 'From chat: widget:sourceChatRef', ...base.slice(6)])
      expect(formRows('task', { status: 'new', recurrence: 'daily', recurrenceSuccessorDate: '2026-06-02' }, device)).toHaveLength(base.length + 1)
    })
  }
})

describe('note form (F9)', () => {
  // The note's panel asks for these two slots; its body editor is drawn by the panel, in between.
  const detailRows = (values: Record<string, unknown>, device: DeviceClass) => selectFormFields('note', { values, device, today, slots: ['location', 'after'] })
    .map((field) => `${withFormLabel(field).label}: ${field.ui.widget ? `widget:${field.ui.widget}` : field.ui.control}`)
  // The source chat widget draws nothing for a note with no chat, as before.
  const base = ['Project: widget:projectLocation', 'From chat: widget:sourceChatRef', 'Belongs to task: reference', 'People: reference-list', 'Tags: tag-list']
  for (const device of ['mac', 'ipad', 'iphone'] as const) {
    it(`note form rows on ${device}`, () => {
      expect(detailRows({}, device)).toEqual(base)
      expect(detailRows({ transcriptId: 'transcript_1' }, device)).toEqual([...base.slice(0, 3), 'Transcript: reference', ...base.slice(3)])
      expect(formRows('note', {}, device)).toContain('Body: widget:markdownBody')
    })
  }
})
