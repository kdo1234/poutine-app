/**
 * "Explain it back" (PLAN.md §16.1 item 3): you explain a page in two sentences; the configured
 * chat model says which of the page's key points you covered, and corrects anything wrong. Without
 * a model you grade yourself against the key points. Pure: prompt, reply parsing, and the grade.
 */
import type { ReviewGrade } from '../../domain/spacedRepetition'
import { isRecord } from '../../domain/unknownText'
import { decodeJsonOrThrow } from '../../domain/jsonDecode'
import { firstToLastBrace } from '../../domain/lineScan.ts'

export interface ExplainPage {
  title: string
  sentence: string
  how: string
  keyPoints: readonly string[]
}

export interface ExplainVerdict {
  /** One entry per key point, in order. */
  covered: boolean[]
  /** One short correction when something you wrote is wrong; empty otherwise. */
  correction: string
}

/** The single user message sent to the configured model. Asks for JSON only, so the reply can be read reliably. */
export function explainPrompt(page: ExplainPage, explanation: string): string {
  const points = page.keyPoints.map((point, i) => `${i + 1}. ${point}`).join('\n')
  return [
    `A learner is studying "${page.title}". The page says:`,
    page.sentence.trim(),
    page.how.trim(),
    '',
    'The key points are:',
    points,
    '',
    'The learner explained it in their own words:',
    `"""${explanation.trim()}"""`,
    '',
    'For each key point, decide whether the explanation covers the idea (the words may differ).',
    'Only if the explanation states something false, give one short correction (at most 25 words).',
    'Missing a key point is not an error: leave "correction" as "" unless something stated is wrong.',
    `Reply with JSON only, exactly this shape: {"covered": [${page.keyPoints.map(() => 'true').join(', ')}], "correction": ""}`,
  ].join('\n')
}

/** Reads the model's reply: the first JSON object in it, with one boolean per key point. Null when unusable. */
export function parseExplainVerdict(reply: string, keyPointCount: number): ExplainVerdict | null {
  const json = firstToLastBrace(reply)
  if (json === null) return null
  try {
    const parsed = decodeJsonOrThrow(json, isRecord)
    if (!Array.isArray(parsed.covered) || parsed.covered.length !== keyPointCount) return null
    if (!parsed.covered.every((value) => typeof value === 'boolean')) return null
    return { covered: parsed.covered, correction: typeof parsed.correction === 'string' ? parsed.correction.trim() : '' }
  } catch {
    // best-effort: a model reply that does not parse reads as no grade, and the caller shows that
    return null
  }
}

/**
 * The grade the explain card gets: all points covered and nothing wrong → easy (comes back rarely);
 * at least half → good; fewer → hard; nothing → again.
 */
export function explainGrade(covered: readonly boolean[], correction = ''): ReviewGrade {
  const hits = covered.filter(Boolean).length
  if (hits === covered.length && !correction) return 'easy'
  if (hits === 0) return 'again'
  return hits * 2 >= covered.length ? 'good' : 'hard'
}

/** The explain card: the prompt on the front; the key points and your latest explanation on the back. */
export function explainCardText(title: string, keyPoints: readonly string[], explanation: string): { front: string; back: string } {
  return {
    front: `In two sentences, explain: ${title}.`,
    back: `${keyPoints.map((point) => `- ${point}`).join('\n')}\n\nYour last explanation: ${explanation.trim()}`,
  }
}

/** The explain card's `learnRef`: one per page, updated in place each time you explain it again. */
export function explainLearnRef(slug: string): string {
  return `${slug}#explain`
}
