import { markdownTextLines } from '../../domain/markdownLineEndings.ts'
/**
 * Run-tab code excerpts (PLAN.md §15.5): each `# <concept:ID>` slice a page shows is at most
 * MAX_EXCERPT_CODE_LINES lines of real code. Comments, blank lines and docstrings don't count, so
 * a short explanatory comment never pushes an excerpt over. Pure; the pack build enforces it.
 */
export const MAX_EXCERPT_CODE_LINES = 6

export function excerptCodeLines(source: string): number {
  let inDocstring = false
  let count = 0
  for (const raw of markdownTextLines(source)) {
    const line = raw.trim()
    if (inDocstring) {
      if (line.includes('"""')) inDocstring = false
      continue
    }
    if (line.startsWith('"""')) {
      if (!(line.length > 3 && line.endsWith('"""'))) inDocstring = true
      continue
    }
    if (line === '' || line.startsWith('#')) continue
    count += 1
  }
  return count
}
