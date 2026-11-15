import { describe, expect, it } from 'vitest'
import { isNaturalTaskCreationRequest, naturalTaskCreationSummary } from './chatTaskRequests'

describe('natural chat task requests', () => {
  it('detects clear natural task creation requests', () => {
    expect(isNaturalTaskCreationRequest('make a task for Alex to review this by next Friday')).toBe(true)
    expect(isNaturalTaskCreationRequest('remind me to follow up with Alex tomorrow')).toBe(true)
  })

  it('does not route help questions or negated requests to task creation', () => {
    expect(isNaturalTaskCreationRequest('how do I make a task?')).toBe(false)
    expect(isNaturalTaskCreationRequest("don't make a task for this")).toBe(false)
    expect(isNaturalTaskCreationRequest('what tasks are due next week?')).toBe(false)
  })

  it('summarizes created task drafts', () => {
    expect(naturalTaskCreationSummary(['Review this'])).toBe('Created task draft "Review this" via the official task extractor. It will autosave from the editor.')
    expect(naturalTaskCreationSummary([])).toBe('I could not find a concrete task in that request.')
  })
})
