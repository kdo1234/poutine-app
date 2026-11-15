import { load } from 'js-yaml'
import { yamlArrayFromModelText } from '../eval/taskSuggestionParsing'
import { scalarText } from './scalarText'
import { untrustedBlock } from './untrustedBlock'

/**
 * Flashcard (term/definition) extraction from note/source/transcript text.
 * Owns the runtime prompt and the tolerant YAML parsing of model output;
 * the panels render suggestions through the shared suggestion-review list
 * and create selected cards via cardCreateFromCapture.
 */

export type FlashcardSuggestion = {
  front: string
  back: string
}

const flashcardExtractionSourceLimit = 24_000

export function flashcardExtractionPrompt(sourceText: string): string {
  const text = sourceText.length > flashcardExtractionSourceLimit
    ? `${sourceText.slice(0, flashcardExtractionSourceLimit)}\n[truncated]`
    : sourceText
  return [
    'You extract flashcards worth memorizing from the text below.',
    '',
    'Rules:',
    '- Pick only durable term/definition or question/answer pairs (concepts, definitions, named facts). Skip opinions, logistics, and one-off details.',
    '- Each card front is one short term or question; the back is a concise definition or answer in the text\'s language.',
    '- Return at most 12 cards. If nothing is worth memorizing, return an empty list.',
    '- Respond with ONLY a YAML list, no prose, in exactly this shape:',
    '',
    '```yaml',
    '- front: "Term or question"',
    '  back: "Definition or answer"',
    '```',
    '',
    'Text:',
    untrustedBlock('source', text),
  ].join('\n')
}

function normalizeFlashcardSuggestion(item: unknown): FlashcardSuggestion | null {
  if (!item || typeof item !== 'object') return null
  const record = item as Record<string, unknown>
  const front = scalarText(record.front ?? record.term ?? record.question).trim()
  const back = scalarText(record.back ?? record.definition ?? record.answer).trim()
  if (!front) return null
  return { front, back }
}

/**
 * Parse model output into flashcard suggestions. Tolerates fenced YAML,
 * surrounding prose, a top-level `cards:` key, and synonym field names
 * (term/definition, question/answer). Returns [] when nothing parses.
 */
export function parseFlashcardSuggestions(modelText: string): FlashcardSuggestion[] {
  const candidate = yamlArrayFromModelText(modelText)
  if (!candidate) return []
  let parsed: unknown
  try {
    parsed = load(candidate)
  } catch {
    // Repair pass: keep only list-shaped lines so trailing prose or a stray
    // header does not sink the whole parse.
    const listLines = candidate
      .split(/\r?\n/)
      .filter((line) => /^\s*(-|front:|back:|term:|definition:|question:|answer:)/i.test(line))
      .join('\n')
    try {
      parsed = load(listLines)
    } catch {
      // best-effort: a suggestion list that is not YAML yields no cards
      return []
    }
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { cards?: unknown }).cards)
      ? (parsed as { cards: unknown[] }).cards
      : null
  if (!list) return []
  return list
    .map((item) => normalizeFlashcardSuggestion(item))
    .filter((item): item is FlashcardSuggestion => item !== null)
}
