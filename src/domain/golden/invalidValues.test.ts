import { describe, expect, it } from 'vitest'
import { routineRunDecision } from '../routineDue'
import type { RoutineRecord } from '../types'
import { normalizeWorkspaceObject } from '../objectSchemas'
import { parseWorkspaceObjectForKind, serializeWorkspaceObjectForSave } from '../objectYaml'
import { fieldsOf, goldenKinds, goldenRecord, schemaOf } from './goldenSamples'

// lens-data.md findings 4, 5, 6, 7 and 13: each test states the right behaviour; they failed until card A3c.

/** `text` with the top-level line `key = value` set (replaced, or added before the first table). */
function withLine(text: string, key: string, value: string): string {
  const line = new RegExp(`^${key} = .*$`, 'mu')
  if (line.test(text)) return text.replace(line, `${key} = ${value}`)
  const table = text.search(/^\[/mu)
  return table === -1 ? `${text.trimEnd()}\n${key} = ${value}\n` : `${text.slice(0, table)}${key} = ${value}\n\n${text.slice(table)}`
}

function textOf(kind: 'task' | 'person' | 'paper' | 'transcript' | 'routine', edits: Record<string, unknown> = {}): string {
  return serializeWorkspaceObjectForSave(kind, goldenRecord(kind, edits), { preserveUnknownFrom: null }).text
}

describe('values the code does not expect (lens-data.md)', () => {
  it('one bad id in a list leaves the good ids when another id is added (lens-data 5)', () => {
    const text = withLine(textOf('task', { assignees: [] }), 'assignees', '["person_golden02", "Bob Smith"]')
    const read = parseWorkspaceObjectForKind(text, 'task')
    expect(read.id).toBe('task_golden01')
    const edited = { ...read, assignees: [...(fieldsOf(read).assignees as string[] ?? []), 'person_golden03'] }
    const saved = serializeWorkspaceObjectForSave('task', edited, { preserveUnknownFrom: text }).text
    expect(fieldsOf(parseWorkspaceObjectForKind(saved, 'task')).assignees).toEqual(['person_golden02', 'person_golden03'])
  })

  it('a person file keeps emails, a primary email and merged ids the schema does not like (lens-data 6)', () => {
    let text = textOf('person', { emails: [], primaryEmail: undefined, mergedIds: [] })
    text = withLine(text, 'emails', '["not an email", "x@y.co"]')
    text = withLine(text, 'primaryEmail', '"nope"')
    text = withLine(text, 'mergedIds', '["bob"]')
    const read = parseWorkspaceObjectForKind(text, 'person')
    expect(read.id).toBe('person_golden01')
    const saved = serializeWorkspaceObjectForSave('person', read, { preserveUnknownFrom: text }).text
    for (const kept of ['not an email', 'x@y.co', 'nope', 'bob']) expect(saved).toContain(kept)
  })

  it('a paper row with a key this build does not know is refused as a whole and the file keeps it (lens-data 7)', () => {
    const text = `${textOf('paper', { rows: [] }).replace(/^rows = \[\]\n/mu, '')}\n[[rows]]\nrowId = "row_a"\ntype = "task"\nheight = 72\nfutureRowKey = "keep me"\n`
    const read = parseWorkspaceObjectForKind(text, 'paper')
    expect(read.id).toBe('paper_golden01')
    expect(serializeWorkspaceObjectForSave('paper', read, { preserveUnknownFrom: text }).text).toContain('futureRowKey = "keep me"')
  })

  it('a task suggestion with a status this build does not know is refused as a whole and the file keeps it (lens-data 7)', () => {
    const text = `${textOf('transcript', { taskSuggestions: [] }).replace(/^taskSuggestions = \[\]\n/mu, '')}\n[[taskSuggestions]]\ntitle = "Suggest"\nstatus = "snoozed"\n`
    const read = parseWorkspaceObjectForKind(text, 'transcript')
    expect(read.id).toBe('transcript_golden01')
    expect(serializeWorkspaceObjectForSave('transcript', read, { preserveUnknownFrom: text }).text).toContain('status = "snoozed"')
  })

  it('a note body with CRLF line endings saves, and reads back with LF endings (lens-data 4)', () => {
    const note = goldenRecord('note', { body: 'line1\r\nline2' })
    const saved = serializeWorkspaceObjectForSave('note', note, { preserveUnknownFrom: null }).text
    expect(fieldsOf(parseWorkspaceObjectForKind(saved, 'note')).body).toBe('line1\nline2')
  })

  it('every Markdown-stored kind saves a CRLF body and reads it back with LF endings (lens-data 4)', () => {
    const kinds = goldenKinds.filter((kind) => schemaOf(kind).markdownDocument === true)
    expect(kinds.length).toBeGreaterThan(0)
    for (const kind of kinds) {
      const bodyField = schemaOf(kind).bodyField ?? ''
      const saved = serializeWorkspaceObjectForSave(kind, goldenRecord(kind, { [bodyField]: 'one\r\ntwo' }), { preserveUnknownFrom: null }).text
      expect(fieldsOf(parseWorkspaceObjectForKind(saved, kind))[bodyField], kind).toBe('one\ntwo')
    }
  })

  it('an empty cron in a routine file is marked invalid, and the routine is not due (lens-data 13)', () => {
    const text = withLine(textOf('routine', { cron: '0 5 * * *' }), 'cron', '""')
    const read = parseWorkspaceObjectForKind(text, 'routine')
    expect(read.id).toBe('routine_golden01')
    expect(read.invalidFields?.cron).toBeDefined()
    const routine = read as RoutineRecord
    const due = routineRunDecision({ ...routine, enabled: true, enabledAt: '2026-01-01T00:00:00.000Z' }, undefined, new Date('2026-03-04T05:00:30.000Z'))
    expect(due).toBeNull()
  })

  it('a blank status in a task file is marked invalid and shows the default', () => {
    const text = withLine(textOf('task'), 'status', '""')
    const read = parseWorkspaceObjectForKind(text, 'task')
    expect(read.invalidFields?.status).toBeDefined()
    expect(fieldsOf(read).status).toBe(schemaOf('task').fields.find((field) => field.key === 'status')?.default)
  })

  it.each(['writeApproval', 'missedRun'])('a blank %s marks a routine invalid, and it isn\'t due', (key) => {
    const text = withLine(textOf('routine', { cron: '0 5 * * *' }), key, '""')
    const routine = parseWorkspaceObjectForKind(text, 'routine') as RoutineRecord
    expect(routine.invalidFields?.[key]).toBeDefined()
    expect(routineRunDecision({ ...routine, enabled: true, enabledAt: '2026-01-01T00:00:00.000Z' }, undefined, new Date('2026-03-04T05:00:30.000Z'))).toBeNull()
  })

  it('the strict read still fills the default, so a merge doesn\'t change', () => {
    const fallback = schemaOf('task').fields.find((field) => field.key === 'status')?.default
    expect(fieldsOf(normalizeWorkspaceObject('task', { ...goldenRecord('task'), status: '' })).status).toBe(fallback)
  })
})
