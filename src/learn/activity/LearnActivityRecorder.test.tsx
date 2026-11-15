import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const adds: Array<{ date: string; device: string; delta: Record<string, number> }> = []
let failNext = false

vi.mock('../../app/contexts/RecordActionsContextHooks', () => ({
  useRecordActions: () => ({
    learndayAddCounts: async (date: string, device: string, delta: Record<string, number>) => {
      adds.push({ date, device, delta })
      if (failNext) {
        failNext = false
        return null
      }
      return { id: `learnday_${date}_${device}` }
    },
  }),
}))
vi.mock('./learndayIds', () => ({ learnDeviceTag: () => 'dev00001', learndayIdFor: (date: string, device: string) => `learnday_${date}_${device}` }))

import { emitLearnActivity } from './activityEvents'
import { LearnActivityRecorder } from './LearnActivityRecorder'

async function settle() {
  for (let hop = 0; hop < 20; hop += 1) await Promise.resolve()
}

beforeEach(() => {
  adds.length = 0
  failNext = false
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 9, 3, 12, 0, 0))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('LearnActivityRecorder', () => {
  it('batches events and adds only the new activity, never totals of its own over the file', async () => {
    render(<LearnActivityRecorder />)
    act(() => {
      emitLearnActivity({ answers: 1, correct: 1 })
      emitLearnActivity({ answers: 1, correct: 0 })
      emitLearnActivity({ solved: 1 })
    })
    expect(adds).toHaveLength(0)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(adds).toEqual([{ date: '2026-10-03', device: 'dev00001', delta: { answers: 2, correct: 1, pages: 0, solved: 1 } }])

    // A later flush adds only what happened since (the orchestrator adds it over the file).
    act(() => { emitLearnActivity({ pages: 1 }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(adds.at(-1)?.delta).toEqual({ answers: 0, correct: 0, pages: 1, solved: 0 })
  })

  it('keeps the activity of a save that did not land for the next flush (nothing dropped, nothing written as zero)', async () => {
    render(<LearnActivityRecorder />)
    failNext = true
    act(() => { emitLearnActivity({ answers: 1, correct: 1 }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    act(() => { emitLearnActivity({ answers: 1, correct: 0 }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(adds.map((add) => add.delta)).toEqual([
      { answers: 1, correct: 1, pages: 0, solved: 0 },
      { answers: 2, correct: 1, pages: 0, solved: 0 },
    ])
  })

  it('flushes pending activity when unmounted', async () => {
    const { unmount } = render(<LearnActivityRecorder />)
    act(() => { emitLearnActivity({ answers: 1, correct: 1 }) })
    unmount()
    await act(settle)
    expect(adds).toEqual([{ date: '2026-10-03', device: 'dev00001', delta: { answers: 1, correct: 1, pages: 0, solved: 0 } }])
  })
})
