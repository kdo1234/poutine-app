// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { normalizeTaskDueDate } from './dueDateNormalizer'
import { parseEvalExtractionOutput, validateEvalExtractionOutput } from './taskSuggestionParsing'
import { at } from '../test/at';

describe('eval due date extraction', () => {
  it('normalizes common relative due date evidence from the local current date', () => {
    const normalized = normalizeTaskDueDate({
      title: 'Decide database choice',
      assignees: ['person_alex'],
      dueDateEvidence: 'Friday of this week',
      urgent: false,
    }, '2026-05-14')

    expect(normalized.task.dueDate).toBe('2026-05-15')
    expect(normalized.diagnostic).toContain('dueDate normalized')
  })

  it('normalizes "by next week" to the end of next week', () => {
    const normalized = normalizeTaskDueDate({
      title: 'Make the cloud provider decision',
      assignees: ['person_alex'],
      dueDateEvidence: 'by next week',
      urgent: false,
    }, '2026-05-14')

    expect(normalized.task.dueDate).toBe('2026-05-22')
    expect(normalized.diagnostic).toContain('next week -> end of next week')
  })

  it('omits non-ISO dueDate values that cannot be resolved and preserves the evidence', () => {
    const normalized = normalizeTaskDueDate({
      title: 'Review vendor brief',
      assignees: ['person_susie'],
      dueDate: 'after the vendor responds',
      urgent: false,
    }, '2026-05-14')

    expect(normalized.task.dueDate).toBeUndefined()
    expect(normalized.task.dueDateEvidence).toBe('after the vendor responds')
    expect(normalized.diagnostic).toBe('dueDate omitted: "after the vendor responds" (unresolved evidence)')
  })

  it('keeps valid ISO due dates and trims provided evidence without adding diagnostics', () => {
    const normalized = normalizeTaskDueDate({
      title: 'Finalize launch plan',
      assignees: ['person_alex'],
      dueDate: '2026-05-20',
      dueDateEvidence: '  2026-05-20  ',
      urgent: false,
    }, '2026-05-14')

    expect(normalized.task.dueDate).toBe('2026-05-20')
    expect(normalized.task.dueDateEvidence).toBe('2026-05-20')
    expect(normalized.diagnostic).toBe('')
  })

  it('returns the original task unchanged when no due date or evidence is present', () => {
    const task = {
      title: 'Schedule design review',
      assignees: ['person_alex'],
      dueDate: undefined,
      urgent: false,
    }

    const normalized = normalizeTaskDueDate(task, '2026-05-14')

    expect(normalized.task).toBe(task)
    expect(normalized.diagnostic).toBe('')
  })

  it('ignores non-ISO dueDate values unless evidence is explicit', () => {
    const parsed = parseEvalExtractionOutput([
      '- title: Decide database choice',
      '  assignees: [person_alex]',
      '  dueDate: "Friday of this week"',
      '  urgent: true',
    ].join('\n'))

    expect(parsed.actual).toHaveLength(1)
    expect(at(parsed.actual, 0).dueDate).toBeUndefined()
    expect(at(parsed.actual, 0).dueDateEvidence).toBeUndefined()
  })

  it('requires current task suggestion field shapes without legacy fields', () => {
    const parsed = parseEvalExtractionOutput([
      '- title: Decide database choice',
      '  assignees: person_alex',
      '  dueDateText: "Friday of this week"',
      '  urgent: "true"',
    ].join('\n'))

    expect(parsed.actual).toEqual([{
      title: 'Decide database choice',
      assignees: [],
      urgent: false,
    }])
  })

  it('recovers from a tasks wrapper with current array assignees and quoted dates', () => {
    const parsed = parseEvalExtractionOutput([
      'tasks:',
      '  - title: Decide database choice',
      '    assignees: [person_alex]',
      '    dueDate: "2026-05-18"',
      '    urgent: true',
    ].join('\n'))

    expect(parsed.parseStatus).toBe('tasks wrapper recovered')
    expect(parsed.actual).toEqual([{
      title: 'Decide database choice',
      assignees: ['person_alex'],
      dueDate: '2026-05-18',
      urgent: true,
    }])
  })

  it('repairs common malformed YAML from local task extraction models', () => {
    const parsed = parseEvalExtractionOutput([
      '- - title: Create new app',
      '  assignees: - person_alex_b',
      '  dueDateEvidence: tomorrow',
      '  dueDate: 2026-06-19',
      '  urgent: false',
    ].join('\n'))

    expect(parsed.parseStatus).toBe('repaired YAML')
    expect(parsed.actual).toEqual([{
      title: 'Create new app',
      assignees: ['person_alex_b'],
      dueDateEvidence: 'tomorrow',
      dueDate: '2026-06-19',
      urgent: false,
    }])
  })

  it('repairs duplicate task mapping keys by keeping the last field value', () => {
    const parsed = parseEvalExtractionOutput([
      '- title: Plan vendor rollout',
      '  assignees:',
      '    - person_alex',
      '  dueDateEvidence: "Define deadline"',
      '  dueDateEvidence: "End of this month"',
      '  dueDate: "2026-06-30"',
      '  urgent: false',
    ].join('\n'))
    const validation = validateEvalExtractionOutput(parsed)

    expect(parsed.parseStatus).toBe('repaired YAML')
    expect(parsed.parseError).toBeUndefined()
    expect(parsed.actual).toEqual([{
      title: 'Plan vendor rollout',
      assignees: ['person_alex'],
      dueDateEvidence: 'End of this month',
      dueDate: '2026-06-30',
      urgent: false,
    }])
    expect(validation.validationStatus).toBe('valid')
    expect(validation.validationIssues).toEqual([])
  })

  it('reports invalid YAML without fabricating parsed tasks', () => {
    const parsed = parseEvalExtractionOutput('- title: [broken')
    const validation = validateEvalExtractionOutput(parsed)

    expect(parsed.actual).toEqual([])
    expect(parsed.parseStatus).toBe('invalid YAML')
    expect(validation.validationStatus).toBe('invalid')
  })
})
