import { describe, expect, it } from 'vitest'
import { backgroundJobTypes, isTaskEvalJobType, jobElapsedMs, jobTypeCanResume, jobTypeCanStop } from './backgroundJobKinds'

describe('background job types (A8)', () => {
  it('lists the seven types, and only the three eval types are task-eval jobs', () => {
    expect(Object.keys(backgroundJobTypes).sort()).toEqual(['backup', 'eval', 'import', 'model-comparison', 'pairs', 'routine', 'transcription'])
    expect((Object.keys(backgroundJobTypes) as Array<keyof typeof backgroundJobTypes>).filter(isTaskEvalJobType).sort()).toEqual(['eval', 'model-comparison', 'pairs'])
  })

  it('Stop works for the eval types and the backup, Continue only for the eval types', () => {
    const types = Object.keys(backgroundJobTypes) as Array<keyof typeof backgroundJobTypes>
    expect(types.filter(jobTypeCanStop).sort()).toEqual(['backup', 'eval', 'model-comparison', 'pairs'])
    expect(types.filter(jobTypeCanResume).sort()).toEqual(['eval', 'model-comparison', 'pairs'])
  })
})

describe('jobElapsedMs (A8)', () => {
  const base = { startedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }
  const now = Date.parse(base.startedAt) + 90_000
  it('a running job counts to now', () => {
    expect(jobElapsedMs({ ...base, phase: 'running' }, now)).toBe(90000)
  })
  it('a finished job counts to its last update', () => {
    expect(jobElapsedMs({ ...base, updatedAt: '2026-01-01T00:00:30.000Z', phase: 'complete' }, now)).toBe(30000)
  })
  it('its own elapsedMs wins', () => {
    expect(jobElapsedMs({ ...base, phase: 'running', elapsedMs: 5 }, now)).toBe(5)
  })
})
