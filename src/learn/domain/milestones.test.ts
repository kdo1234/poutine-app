// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { completedMilestone } from './milestones'

const concepts = [
  { id: 'a', step: 0, phase: 1 },
  { id: 'b', step: 1, phase: 1 },
  { id: 'c', step: 1, phase: 1 },
  { id: 'd', step: 2, phase: 2 },
]
const steps = [
  { n: 0, phase: 1, title: 'Start' },
  { n: 1, phase: 1, title: 'Middle' },
  { n: 2, phase: 2, title: 'End' },
]
const set = (...ids: string[]) => new Set(ids)

describe('completedMilestone', () => {
  it('is null when nothing new is done, or a step is still unfinished', () => {
    expect(completedMilestone(concepts, steps, set('a'), set('a'))).toBeNull()
    expect(completedMilestone(concepts, steps, set('a'), set('a', 'b'))).toBeNull()
  })

  it('reports a finished step with its title', () => {
    expect(completedMilestone(concepts, steps, set(), set('a'))).toEqual({ level: 'step', label: 'Step 0 complete: Start' })
  })

  it('prefers the phase when the step also finishes it', () => {
    expect(completedMilestone(concepts, steps, set('a', 'b'), set('a', 'b', 'c'))).toEqual({ level: 'phase', label: 'Phase 1 complete!' })
  })

  it('prefers the course when the last page is finished', () => {
    expect(completedMilestone(concepts, steps, set('a', 'b', 'c'), set('a', 'b', 'c', 'd'))).toEqual({ level: 'course', label: 'Course complete!' })
  })
})
