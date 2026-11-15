/**
 * Mistakes become cards (PLAN.md §16.1 item 4): a card made from what *you* got wrong. The front
 * shows your answer and asks what's wrong; the back is the explanation. Never created
 * automatically: the learner taps "Save this mistake as a card". Pure; the UI saves it through
 * `cardCreateFromCapture` with the page's study id as `sourceId`, so it is a Learn card.
 */

import type { CardRecord } from '../../domain/types'
import { markdownTextLines } from '../../domain/markdownLineEndings.ts'
import { trimTrailingWhitespace } from '../../domain/trailingTrim.ts'

export interface MistakeCardDraft {
  front: string
  back: string
}

/** Longest stretch of a learner's answer kept on a card front; longer code is cut with "…". */
export const MISTAKE_SNIPPET_LINES = 8

function snippet(code: string): string {
  const lines = markdownTextLines(trimTrailingWhitespace(code))
  const kept = lines.slice(0, MISTAKE_SNIPPET_LINES).join('\n')
  return lines.length > MISTAKE_SNIPPET_LINES ? `${kept}\n# …` : kept
}

/** An exercise Check that failed: your code, and what the check or the error explainer said. */
export function exerciseMistakeCard(input: { title: string; exerciseId: string; code: string; explanation: string; fix?: string }): MistakeCardDraft {
  const back = input.fix ? `${input.explanation}\n\nTry: ${input.fix}` : input.explanation
  return {
    front: `${input.title} · ${input.exerciseId}: this attempt failed. What's wrong with it?\n\n\`\`\`python\n${snippet(input.code)}\n\`\`\``,
    back,
  }
}

/** A typed answer (a shape card, or an order card) that was wrong. */
export function answerMistakeCard(input: { question: string; yourAnswer: string; correct: string }): MistakeCardDraft {
  return {
    front: `${input.question}\n\nYou answered: ${input.yourAnswer.trim() || '(nothing)'}. What's the right answer, and why was yours wrong?`,
    back: input.correct,
  }
}

// ── "Last time you answered" (§16.1 item 4): a card's last wrong typed answer, on the card. ──

/** Longest wrong answer stored on a card; a longer one is cut with "…". */
export const MAX_LAST_WRONG_ANSWER = 500

/**
 * What a checked answer writes on its card, in the review's own write: `undefined` is no check, `null`
 * a right answer. A right answer moves the clock even though it stores nothing, so the clearing beats
 * an older wrong answer from another device (the `lastWrong` clock group, merge.yaml); with nothing
 * stored it writes nothing.
 */
export function lastWrongAnswerFields(
  card: Partial<Pick<CardRecord, 'lastWrongAnswer'>>,
  wrongAnswer: string | null | undefined,
  at: string,
): Partial<Pick<CardRecord, 'lastWrongAnswer' | 'lastWrongAt'>> {
  if (wrongAnswer === undefined) return {}
  const answer = wrongAnswer?.trim() ?? ''
  if (!answer && !card.lastWrongAnswer) return {}
  const capped = answer.length > MAX_LAST_WRONG_ANSWER ? `${answer.slice(0, MAX_LAST_WRONG_ANSWER - 1)}…` : answer
  return { lastWrongAnswer: capped, lastWrongAt: at }
}
