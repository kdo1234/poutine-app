// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const played: string[] = []
vi.mock(import('./sounds'), async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, playLearnSound: (cue: string) => { played.push(cue) } }
})

import { nextStreak, resetAnswerStreakForTests, STREAK_MILESTONES } from './answerStreak'
import { feedbackForAnswer, feedbackForFailedCheck, feedbackForSolved } from './learnFeedback'
import { soundNotes, type LearnSoundCue } from './sounds'
import { learnSoundEnabled, resetLearnSoundPreferenceForTests, setLearnSoundEnabled } from './soundPreference'

beforeEach(() => {
  played.length = 0
  resetAnswerStreakForTests()
})

afterEach(() => {
  resetLearnSoundPreferenceForTests()
  globalThis.localStorage?.clear()
})

describe('nextStreak', () => {
  it('counts right answers, resets on a wrong one, and keeps the best', () => {
    let state = { current: 0, best: 0 }
    for (let i = 0; i < 3; i += 1) state = nextStreak(state, true)
    expect(state).toMatchObject({ current: 3, best: 3 })
    const reset = nextStreak(state, false)
    expect(reset).toEqual({ current: 0, best: 3, milestone: null })
  })

  it('reports each milestone exactly when it is reached', () => {
    let state = { current: 0, best: 0 }
    const hits: number[] = []
    for (let i = 0; i < 30; i += 1) {
      const update = nextStreak(state, true)
      if (update.milestone) hits.push(update.milestone)
      state = update
    }
    expect(hits).toEqual(STREAK_MILESTONES.filter((m) => m <= 30))
  })
})

describe('feedbackForAnswer', () => {
  it('plays correct / wrong for auto-checked answers', () => {
    feedbackForAnswer(true)
    feedbackForAnswer(false)
    expect(played).toEqual(['correct', 'wrong'])
  })

  it('never punishes a self-graded "Again" and only ticks on "Good"', () => {
    feedbackForAnswer(true, { selfGraded: true })
    feedbackForAnswer(false, { selfGraded: true })
    expect(played).toEqual(['tick'])
  })

  it('celebrates the 5th right answer in a row with the streak cue', () => {
    let last = feedbackForAnswer(true)
    for (let i = 0; i < 4; i += 1) last = feedbackForAnswer(true)
    expect(last).toEqual({ streak: 5, celebrate: 'streak', milestone: 5 })
    expect(played.at(-1)).toBe('streak')
  })

  it('celebrates a solved exercise and resets the streak on a failed check', () => {
    expect(feedbackForSolved()).toMatchObject({ streak: 1, celebrate: 'solved' })
    expect(feedbackForFailedCheck()).toMatchObject({ streak: 0, celebrate: null })
    expect(played).toEqual(['solved', 'wrong'])
  })
})

describe('soundNotes', () => {
  it('gives every cue at least one audible, short note', () => {
    const cues: LearnSoundCue[] = ['correct', 'wrong', 'tick', 'solved', 'streak', 'step']
    for (const cue of cues) {
      const notes = soundNotes(cue)
      expect(notes.length).toBeGreaterThan(0)
      for (const note of notes) {
        expect(note.freq).toBeGreaterThan(100)
        expect(note.gain).toBeGreaterThan(0)
        expect(note.at + note.length).toBeLessThan(1.2)
      }
    }
  })

  it('makes "wrong" lower than "correct"', () => {
    expect(Math.max(...soundNotes('wrong').map((n) => n.freq))).toBeLessThan(Math.min(...soundNotes('correct').map((n) => n.freq)))
  })
})

describe('sound preference', () => {
  it('is on by default and remembers being muted', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, clear: () => store.clear() })
    expect(learnSoundEnabled()).toBe(true)
    setLearnSoundEnabled(false)
    resetLearnSoundPreferenceForTests()
    expect(learnSoundEnabled()).toBe(false)
    vi.unstubAllGlobals()
  })
})

describe('volume and haptics', () => {
  it('maps the 0–100 volume to the master gain, 50 being the old default', async () => {
    const { masterGainFor, LEARN_SOUND_VOLUME } = await import('./sounds')
    expect(masterGainFor(50)).toBeCloseTo(LEARN_SOUND_VOLUME)
    expect(masterGainFor(0)).toBe(0)
    expect(masterGainFor(100)).toBeCloseTo(LEARN_SOUND_VOLUME * 2)
    expect(masterGainFor(250)).toBeCloseTo(LEARN_SOUND_VOLUME * 2)
  })

  it('clamps and remembers the volume and the haptics switch', async () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, clear: () => store.clear() })
    const prefs = await import('./soundPreference')
    prefs.resetLearnSoundPreferenceForTests()
    expect(prefs.learnVolume()).toBe(prefs.DEFAULT_LEARN_VOLUME)
    expect(prefs.learnHapticsEnabled()).toBe(true)
    prefs.setLearnVolume(137)
    prefs.setLearnHapticsEnabled(false)
    prefs.resetLearnSoundPreferenceForTests()
    expect(prefs.learnVolume()).toBe(100)
    expect(prefs.learnHapticsEnabled()).toBe(false)
    vi.unstubAllGlobals()
  })

  it('gives a wrong answer a soft tap and achievements a success tap', async () => {
    const { hapticFor } = await import('./haptics')
    expect(hapticFor('wrong')).toBe('medium')
    expect(hapticFor('correct')).toBe('light')
    expect(['solved', 'streak', 'step'].map((cue) => hapticFor(cue as 'solved'))).toEqual(['success', 'success', 'success'])
  })
})
