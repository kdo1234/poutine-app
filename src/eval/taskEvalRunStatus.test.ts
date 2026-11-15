import { describe, expect, it } from 'vitest'
import type { BackgroundJobPhase, TaskExtractionEvalStatus } from '../app/types'
import { taskEvalRunActive, taskEvalStatusAfterPause, taskEvalStatusAfterStop, taskEvalStatusOfJobPhase } from './taskEvalRunStatus'

const status = (phase: TaskExtractionEvalStatus['phase']): TaskExtractionEvalStatus => ({ phase, message: 'm' })

describe('taskEvalRunStatus transitions', () => {
  it.each([['idle', false], ['running', true], ['paused', true], ['stopping', true]] as const)('%s is active: %s', (phase, active) => {
    expect(taskEvalRunActive(status(phase))).toBe(active)
  })

  it.each([
    ['running', 'running'], ['paused', 'paused'], ['stopping', 'stopping'],
    ['complete', 'idle'], ['cancelled', 'idle'], ['error', 'idle'],
  ] as const satisfies ReadonlyArray<readonly [BackgroundJobPhase, TaskExtractionEvalStatus['phase']]>)('job phase %s gives %s', (job, expected) => {
    expect(taskEvalStatusOfJobPhase(job, 'step')).toEqual({ phase: expected, message: 'step' })
  })

  it.each([
    ['running', true, 'paused'], ['paused', true, 'paused'], ['idle', true, 'idle'], ['stopping', true, 'stopping'],
    ['paused', false, 'running'], ['running', false, 'running'], ['idle', false, 'idle'], ['stopping', false, 'stopping'],
  ] as const)('%s with paused=%s becomes %s', (from, paused, expected) => {
    expect(taskEvalStatusAfterPause(status(from), paused).phase).toBe(expected)
  })

  it('a stop moves a live run to stopping with the given message and leaves idle alone', () => {
    for (const from of ['running', 'paused', 'stopping'] as const) expect(taskEvalStatusAfterStop(status(from), 'Stopping…')).toEqual({ phase: 'stopping', message: 'Stopping…' })
    const idle = status('idle')
    expect(taskEvalStatusAfterStop(idle, 'Stopping…')).toBe(idle)
  })
})
