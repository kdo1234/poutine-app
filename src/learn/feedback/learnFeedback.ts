/**
 * The one entry point Learn surfaces call when something is answered or achieved. It decides the
 * sound, updates the session answer streak and says whether to celebrate; surfaces only render the
 * returned celebration (see `CelebrationBurst`). Keeping the rules here means every surface sounds
 * and behaves alike (docs/ui-component-strategy.md, "Learn Feedback").
 */
import { emitLearnActivity } from '../activity/activityEvents'
import { recordStreakAnswer } from './answerStreak'
import { playLearnHaptic } from './haptics'
import { playLearnSound, type LearnSoundCue } from './sounds'

/** Every cue is both a sound and (on iPhone/iPad) a tap; each obeys its own setting. */
function cue(name: LearnSoundCue): void {
  playLearnSound(name)
  playLearnHaptic(name)
}

export type CelebrationKind = 'streak' | 'solved' | 'step'

export interface AnswerFeedback {
  streak: number
  /** Set when this answer should be celebrated (a streak milestone). */
  celebrate: CelebrationKind | null
  milestone: number | null
}

/**
 * An answer was graded. `selfGraded` is for flip-and-grade cards: "Good" gets only a quiet tick and
 * "Again" plays nothing, so honest self-grading is never punished (it would bias spaced repetition).
 */
export function feedbackForAnswer(correct: boolean, options: { selfGraded?: boolean } = {}): AnswerFeedback {
  emitLearnActivity({ answers: 1, correct: correct ? 1 : 0 })
  const update = recordStreakAnswer(correct)
  if (update.milestone) {
    cue('streak')
    return { streak: update.current, celebrate: 'streak', milestone: update.milestone }
  }
  if (options.selfGraded) {
    if (correct) cue('tick')
  } else {
    cue(correct ? 'correct' : 'wrong')
  }
  return { streak: update.current, celebrate: null, milestone: null }
}

/** An exercise's or rebuild's tests passed. Counts toward the streak too. */
export function feedbackForSolved(): AnswerFeedback {
  emitLearnActivity({ solved: 1 })
  const update = recordStreakAnswer(true)
  cue(update.milestone ? 'streak' : 'solved')
  return { streak: update.current, celebrate: update.milestone ? 'streak' : 'solved', milestone: update.milestone }
}

/** An exercise's tests failed: a soft "not quite", and the streak resets. */
export function feedbackForFailedCheck(): AnswerFeedback {
  return feedbackForAnswer(false)
}

/** A step (or phase) was finished. */
export function feedbackForStepComplete(): void {
  cue('step')
}

/**
 * The learner judged their own pre-read guess. Guesses are for priming, not memory, so this never
 * touches the streak or the day's activity: a right guess gets the correct chime, a wrong one nothing.
 */
export function feedbackForGuess(right: boolean): void {
  if (right) cue('correct')
}
