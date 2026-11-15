/**
 * The in-session answer streak: right answers in a row across every Learn surface (quick check,
 * warm-up, review, exercises). Intentionally one global, in-memory counter for the app session — a
 * learner moving from the Read tab to Review keeps their run — and never persisted. A wrong answer
 * resets it quietly; there is no "streak lost" message.
 */
import { createChangeSignal } from '../../domain/externalStore'
import { useSyncExternalStore } from 'react'

/** Streak lengths that earn a celebration. */
export const STREAK_MILESTONES = [5, 10, 25, 50, 100] as const

export interface StreakState {
  current: number
  best: number
}

export interface StreakUpdate extends StreakState {
  /** The milestone just reached, if any. */
  milestone: number | null
}

/** Pure: the next streak after one answer. */
export function nextStreak(state: StreakState, correct: boolean): StreakUpdate {
  if (!correct) return { current: 0, best: state.best, milestone: null }
  const current = state.current + 1
  const milestone = (STREAK_MILESTONES as readonly number[]).includes(current) ? current : null
  return { current, best: Math.max(state.best, current), milestone }
}

let state: StreakState = { current: 0, best: 0 }
const changes = createChangeSignal()

export function recordStreakAnswer(correct: boolean): StreakUpdate {
  const update = nextStreak(state, correct)
  state = { current: update.current, best: update.best }
  changes.notify()
  return update
}

function answerStreak(): StreakState {
  return state
}

function subscribe(listener: () => void): () => void {
  return changes.subscribe(listener)
}

export function useAnswerStreak(): StreakState {
  return useSyncExternalStore(subscribe, answerStreak, answerStreak)
}

export function resetAnswerStreakForTests(): void {
  state = { current: 0, best: 0 }
  changes.clear()
}
