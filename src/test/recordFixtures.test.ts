import { describe, expect, it } from 'vitest'
import { objectKinds } from '../domain/objectKindConfig'
import { objectSchemas, requiredFieldsHaveValues, validateObjectFields } from '../domain/objectSchemas'
import { failedObjectMutationReport } from './objectMutationReportFixtures'
import {
  deferred,
  failedReport,
  okReport,
  recordFixture,
  taskRecord,
  taskRecordFixture,
} from './recordFixtures'

describe('record fixtures (R15d)', () => {
  it('builds a schema-valid record for every kind, and a caller cannot mutate the next record', () => {
    for (const kind of objectKinds) {
      const record = recordFixture(kind) as unknown as Record<string, unknown>
      expect(requiredFieldsHaveValues(objectSchemas[kind], record), kind).toBe(true)
      expect(validateObjectFields(objectSchemas[kind], record), kind).toEqual({})
    }
    const first = taskRecord()
    first.assignees.push('person_alex')
    expect(taskRecord().assignees).toEqual([])
    expect(taskRecord().sourceQuoteText).toBe('')
    expect(taskRecord({ name: 'Ship' }).name).toBe('Ship')
  })

  it('keeps the read-model task fixture shape the existing tests build', () => {
    expect(taskRecordFixture()).toEqual({
      id: 'task_1',
      name: 'Task',
      status: 'open',
      assignees: [],
      sequence: 0,
      sourceQuoteText: '',
      recurrence: '',
      dueDate: '2026-07-01',
      urgent: false,
      createdAt: '2026-06-27T10:00:00.000Z',
      updatedAt: '2026-06-27T10:05:00.000Z',
      pinned: false,
      archived: false,
    })
    expect(taskRecordFixture({ name: 'Ship' }).name).toBe('Ship')
  })

  it('resolves and rejects a deferred promise from the outside', async () => {
    const ok = deferred<string>()
    ok.resolve('done')
    await expect(ok.promise).resolves.toBe('done')
    const bad = deferred<string>()
    bad.reject(new Error('nope'))
    await expect(bad.promise).rejects.toThrow('nope')
  })

  it('builds the shared ok and failed mutation reports', () => {
    expect(okReport()).toMatchObject({ ok: true, failed: [], unreconciledObjectIds: [] })
    expect(failedReport('save failed', {}, { kind: 'note', objectId: 'note_linked' })).toEqual(
      failedObjectMutationReport({ message: 'save failed', kind: 'note', objectId: 'note_linked', source: 'orchestrator' }),
    )
    expect(failedReport('delete failed', { operation: 'delete' }, { kind: 'transcript', objectId: 'transcript_failed', operation: 'delete' }).failed[0])
      .toMatchObject({ operation: 'delete', objectId: 'transcript_failed' })
  })
})
