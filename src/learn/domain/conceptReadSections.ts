import { markdownTextLines } from '../../domain/markdownLineEndings.ts'
import { trimTrailingWhitespace } from '../../domain/trailingTrim.ts'
/**
 * Pure text-splitting rules for the v8 Read tab (PLAN.md §12.2, design §10.1,
 * criticality.md §5). The pack stores "Picture it" and "How it works" as a
 * single markdown block each, but the UI renders each block's trailing aside
 * — "Breaks down where: …" / "In words: …" — as a visually quieter line
 * beneath the main prose/formula. These helpers do the splitting so the
 * component stays presentational.
 */

export interface PictureItSplit {
  /** The analogy prose before the marker (or the whole text when there's no marker). */
  analogy: string
  /** The "Breaks down where: …" sentence, or '' when absent. */
  breaksDownWhere: string
}

const BREAKS_DOWN_WHERE_MARKER = 'Breaks down where:'

/** Splits a "Picture it" markdown block at "Breaks down where:" (design §10.1 requires the phrase verbatim). */
export function splitPictureItAt(text: string): PictureItSplit {
  const index = text.indexOf(BREAKS_DOWN_WHERE_MARKER)
  if (index === -1) return { analogy: text.trim(), breaksDownWhere: '' }
  return {
    analogy: text.slice(0, index).trim(),
    breaksDownWhere: text.slice(index).trim(),
  }
}

export interface HowItWorksSplit {
  /** The formula (or the ≤6 quoted code lines) and any surrounding prose, before the gloss. */
  formula: string
  /** The "In words: …" paragraph, or '' when absent (a code-only "How it works"). */
  inWords: string
}

const IN_WORDS_MARKER = 'In words:'

/** Splits a "How it works" markdown block at "In words:" (design §10.1: the formula is always immediately followed by this paragraph). */
export function splitHowItWorks(text: string): HowItWorksSplit {
  const index = text.indexOf(IN_WORDS_MARKER)
  if (index === -1) return { formula: text.trim(), inWords: '' }
  return {
    formula: text.slice(0, index).trim(),
    inWords: text.slice(index).trim(),
  }
}

const HIDDEN_CHECK_BLOCK = /```python check[\s\S]*?```/g

/**
 * Removes the "Worked example" section's hidden ```python check``` block
 * (design §10.1: it recomputes and asserts the numbers shown, but is never
 * displayed to the learner). Defensive: strips it here even if a future pack
 * build already omits it, so a content-pipeline regression can't leak the
 * check into the UI.
 */
export function stripHiddenCheckBlocks(markdown: string): string {
  return markdown.replace(HIDDEN_CHECK_BLOCK, '').trim()
}

const BLOCK_START = /^(?:[-*+]\s|\d+[.)]\s|\||```|\$\$|#)/u

/**
 * A worked example is written one step per line, but markdown joins consecutive lines into one
 * paragraph. This keeps each line on its own line (a markdown hard break), leaving code fences,
 * lists, tables and display math alone.
 */
export function keepLineBreaks(markdown: string): string {
  const lines = markdownTextLines(markdown)
  let inFence = false
  return lines
    .map((line, index) => {
      const trimmed = line.trim()
      if (trimmed.startsWith('```')) {
        inFence = !inFence
        return line
      }
      const next = lines[index + 1]?.trim() ?? ''
      if (inFence || !trimmed || !next || BLOCK_START.test(trimmed) || BLOCK_START.test(next)) return line
      return `${trimTrailingWhitespace(line)}  `
    })
    .join('\n')
}

/**
 * A worked example as revealable steps (PLAN.md §16.1 item 1): one step per non-empty line,
 * except that a fenced code block stays whole and a heading is revealed together with the line
 * after it.
 */
export function workedExampleSteps(markdown: string): string[] {
  const steps: string[] = []
  let fence: string[] | null = null
  let pendingHeading: string | null = null
  for (const line of markdownTextLines(markdown)) {
    const trimmed = line.trim()
    if (fence) {
      fence.push(line)
      if (trimmed.startsWith('```')) {
        steps.push(fence.join('\n'))
        fence = null
      }
      continue
    }
    if (trimmed.startsWith('```')) {
      fence = [line]
      continue
    }
    if (!trimmed) continue
    if (/^#{1,6}\s/u.test(trimmed)) {
      pendingHeading = pendingHeading ? `${pendingHeading}\n${line}` : line
      continue
    }
    steps.push(pendingHeading ? `${pendingHeading}\n\n${line}` : line)
    pendingHeading = null
  }
  if (fence) steps.push(fence.join('\n'))
  if (pendingHeading) steps.push(pendingHeading)
  return steps
}
