// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { blankOverwriteReason, objectFileKindForPath, summarizeObjectText } from './devInvariantRules'

const note = (body: string, createdAt = '2026-05-11T10:00:00.000Z', extra = '') => `+++
format = "poutine.note.v1"
id = "note_00000001"
createdAt = ${createdAt}
updatedAt = 2026-05-11T10:06:00.000Z
${extra}+++
${body}
`

const task = (name: string, createdAt = '2026-05-11T10:00:00.000Z') => `format = "poutine.task.v1"
id = "task_00000001"
createdAt = ${createdAt}
updatedAt = 2026-05-11T10:05:00.000Z
name = "${name}"
status = "new"
urgent = false
`

describe('invariant rules: blank objects', () => {
  it('a note with only bookkeeping and no body is blank; one with a body or links is not', () => {
    expect(summarizeObjectText('note', note('')).blank).toBe(true)
    expect(summarizeObjectText('note', note('Launch checklist')).blank).toBe(false)
    expect(summarizeObjectText('note', note('', undefined, 'people = ["person_00000001"]\n')).blank).toBe(false)
  })

  it("a task with a new task's defaults (new, not urgent) is blank; a named task is not", () => {
    expect(summarizeObjectText('task', task('')).blank).toBe(true)
    expect(summarizeObjectText('task', task('Review brief')).blank).toBe(false)
  })

  it('reports a blank object of a different incarnation, or an empty file, over an object with content', () => {
    expect(blankOverwriteReason('note', note('Launch checklist'), note('', '2026-09-27T23:04:55.000Z'))).toMatch(/replaced with a blank note/u)
    expect(blankOverwriteReason('task', task('Review brief'), task('', '2026-09-27T23:04:55.000Z'))).toMatch(/blank task/u)
    expect(blankOverwriteReason('note', note('Launch checklist'), '')).toMatch(/empty file/u)
  })

  it('does not report a person clearing an object (same createdAt), a new file, or a write over a blank or unreadable file', () => {
    expect(blankOverwriteReason('note', note('Launch checklist'), note(''))).toBeNull()
    expect(blankOverwriteReason('note', null, note('', '2026-09-27T23:04:55.000Z'))).toBeNull()
    expect(blankOverwriteReason('note', note(''), note('', '2026-09-27T23:04:55.000Z'))).toBeNull()
    expect(blankOverwriteReason('note', 'not toml at all = = =', note('', '2026-09-27T23:04:55.000Z'))).toBeNull()
    expect(blankOverwriteReason('note', note('Launch checklist'), note('Launch checklist, edited'))).toBeNull()
  })

  it('classifies object files by kind directory', () => {
    expect(objectFileKindForPath('/vault', '/vault/note/note_00000001.md')).toBe('note')
    expect(objectFileKindForPath('C:\\vault', 'C:\\vault\\note\\note_00000001.md')).toBe('note')
    expect(objectFileKindForPath('/vault', '/vault/task/task_00000001.toml')).toBe('task')
    expect(objectFileKindForPath('/vault', '/vault/.poutine/diagnostics/runtime-debug.jsonl')).toBeNull()
    expect(objectFileKindForPath('/vault', '/vault/chat/chat_1.json')).toBeNull()
  })
})
