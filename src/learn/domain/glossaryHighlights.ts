/**
 * Inline glossary tooltips (PLAN.md §15.7): which words on a page get a dotted underline that
 * shows the glossary's one-line definition. Only the first occurrence of each term on a page is
 * marked, never a term the page itself explains, and never inside code or math. Pure: the Read
 * tab plans the page, and `remarkGlossary` (ConceptMarkdown) marks each section's share.
 */
import type { GlossaryEntry } from './packTypes.ts'
import { escapeRegExp } from '../../domain/regExpEscape.ts'
import { blankParenSpans } from '../../domain/lineScan.ts'

/** Words too everyday to underline, even though a glossary entry mentions them. */
const TOO_COMMON = new Set(['training', 'step', 'supervised', 'stochastic', 'expected value', 'prompt', 'decode', 'decoding', 'model', 'word', 'block'])

/**
 * The words a term shows up as in text: "KV cache / prefill / decode" → ["KV cache", "prefill"],
 * "top-k / top-p (nucleus)" → ["top-k", "top-p"], "bias (two meanings)" → ["bias"].
 */
export function glossarySurfaceForms(term: string): string[] {
  return blankParenSpans(term)
    .split(/(?<!\s)(?:\s+\/\s+|\s+vs\.?\s+)/u)
    .map((form) => form.trim())
    .filter((form) => form.length >= 2 && !TOO_COMMON.has(form.toLowerCase()))
}

/**
 * Each entry's surface forms, with a word that is some other entry's whole term left to that
 * entry: "embedding" belongs to the "embedding" entry, not to "positional encoding / embedding".
 */
export function glossaryFormsByTerm(glossary: readonly GlossaryEntry[]): Map<string, string[]> {
  const wholeTerms = new Set(glossary.map((entry) => entry.term.toLowerCase()))
  return new Map(
    glossary.map((entry) => {
      const forms = glossarySurfaceForms(entry.term)
      const own = forms.length === 1 ? forms : forms.filter((form) => !wholeTerms.has(form.toLowerCase()))
      return [entry.term, own] as const
    }),
  )
}

/** Matches any surface form as a whole word (an optional plural "s"/"es"), longest form first. */
export function glossaryMatcher(forms: readonly string[]): RegExp | null {
  if (forms.length === 0) return null
  const alternatives = [...forms].sort((a, b) => b.length - a.length).map(escapeRegExp)
  return new RegExp(`(?<![\\p{L}\\p{N}_-])(?:${alternatives.join('|')})(?:e?s)?(?![\\p{L}\\p{N}_-])`, 'iu')
}

/** Markdown with code and math blanked out, so a term inside `code` or $math$ never counts. */
export function proseOnly(markdown: string): string {
  const blank = (match: string) => match.replace(/[^\n]/gu, ' ')
  return markdown
    .replace(/```[\s\S]*?```/gu, blank)
    .replace(/\$\$[\s\S]*?\$\$/gu, blank)
    .replace(/`[^`\n]*`/gu, blank)
    .replace(/\$[^$\n]+\$/gu, blank)
}

/** A glossary entry to mark in one section, with the exact words that stand for it. */
export interface GlossaryHighlight extends GlossaryEntry {
  forms: string[]
}

/**
 * For each section of a page, in reading order, the glossary entries to mark in it: each term at
 * most once per page (in the first section that mentions it), skipping terms `ownerId` explains.
 */
export function planGlossaryHighlights(sections: readonly string[], glossary: readonly GlossaryEntry[], ownerId: string): GlossaryHighlight[][] {
  const formsOf = glossaryFormsByTerm(glossary)
  const candidates = glossary.filter((entry) => entry.owner !== ownerId)
  const placed = new Set<string>()
  return sections.map((section) => {
    const prose = proseOnly(section)
    const here: GlossaryHighlight[] = []
    for (const entry of candidates) {
      if (placed.has(entry.term)) continue
      const forms = formsOf.get(entry.term) ?? []
      const matcher = glossaryMatcher(forms)
      if (matcher && matcher.test(prose)) {
        here.push({ ...entry, forms })
        placed.add(entry.term)
      }
    }
    return here
  })
}
