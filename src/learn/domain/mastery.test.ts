// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { deriveMasteryState } from './mastery'

describe('deriveMasteryState', () => {
  it('is not-started with no study record', () => {
    expect(deriveMasteryState(undefined, [])).toBe('not-started')
  })

  it('is in-progress when the study exists but is not done', () => {
    expect(deriveMasteryState({ state: 'in-progress' }, [])).toBe('in-progress')
  })

  it('is done when the study is done but there are no cards yet', () => {
    expect(deriveMasteryState({ state: 'done' }, [])).toBe('done')
  })

  it('is done when the study is done but not every card interval is >= 21 days', () => {
    expect(
      deriveMasteryState({ state: 'done' }, [{ intervalDays: 30 }, { intervalDays: 5 }]),
    ).toBe('done')
  })

  it('is mastered when done, with at least one card, and every card interval >= 21 days', () => {
    expect(
      deriveMasteryState({ state: 'done' }, [{ intervalDays: 21 }, { intervalDays: 45 }]),
    ).toBe('mastered')
  })
})
