// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { normalizeEvalExtractionResult } from './taskEvalExtraction'
import { at } from '../test/at';

describe('normalizeEvalExtractionResult', () => {
  it('keeps the normalized due date on the scored task payload', () => {
    const result = normalizeEvalExtractionResult({
      parseStatus: 'parsed',
      actual: [{
        title: 'Prepare the launch notes',
        assignees: ['person_alex'],
        dueDate: '2026-05-20',
        dueDateEvidence: 'by next Friday',
        urgent: false,
      }],
    }, '2026-05-15')

    expect(at(result.actual, 0).dueDate).toBe('2026-05-22')
    expect(result.validationStatus).toBe('valid')
    expect(result.dueDateDiagnostics).toEqual([
      'dueDate normalized: "by next Friday" -> 2026-05-22 (next friday)',
    ])
  })
})
