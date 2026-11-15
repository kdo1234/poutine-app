/**
 * Whether two engines read a page alike (docs/camera-capture-ocr-design.md D8), and which stored run
 * a page shows. Pure: the extraction queue (electron/sourceTextExtractionQueue.ts) and the re-run
 * action (src/services/pageOcrRerun.ts) decide from the runs file read inside their write job.
 */
import { sequenceEditDistance } from './editDistance'
import type { OcrRun } from './ocrTypes'
import { markdownPlainExcerpt } from './references'

/** The page's review sentence when the Ollama text and the Vision text are too far apart. */
export const enginesDisagreeReason = 'Review: the engines disagree'

/**
 * A Markdown table's separator row (`| --- | :---: |`): what `/^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/u`
 * matched, read cell by cell so a long blank run is not rescanned.
 */
function isTableSeparatorLine(line: string): boolean {
  let row = line.trim()
  if (row.startsWith('|')) row = row.slice(1)
  if (row.endsWith('|')) row = row.slice(0, -1)
  return row.split('|').every((cell) => /^:?-{3,}:?$/u.test(cell.trim()))
}

/** Each pipe and the blank runs on either side of it become one space (the old `\s*` pipe `\s*` replace). */
function pipesToSpaces(text: string): string {
  const cells = text.split('|')
  return cells.map((cell, index) => {
    const start = index > 0 ? cell.trimStart() : cell
    return index < cells.length - 1 ? start.trimEnd() : start
  }).join(' ')
}

/** A model's Markdown as plain text, line by line: headings, list markers, emphasis, links, code fences and table pipes removed. */
export function ocrMarkdownPlainText(markdown: string): string {
  return markdown
    .split(/\r?\n/u)
    .filter((line) => !isTableSeparatorLine(line))
    .map((line) => markdownPlainExcerpt(pipesToSpaces(line.trim().replace(/^\|/u, '').replace(/\|$/u, ''))))
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

/**
 * The most words of each reading the comparison looks at. The word edit distance costs n x m steps,
 * and a run's text comes from a synced `<pageId>.ocr.json` anyone sharing the vault can write: a dense
 * page holds about 1000 words, so 5000 leaves every real page whole and caps one comparison at 25M steps.
 */
const ocrComparisonWordCap = 5000
// The characters read before the words are cut: a generous bound for 5000 words, so the Markdown pass stays small too.
const ocrComparisonCharCap = ocrComparisonWordCap * 64

/** The words two readings are compared by: lower-cased, without Markdown syntax or punctuation, at most `ocrComparisonWordCap`. */
function ocrComparisonWords(text: string): string[] {
  return ocrMarkdownPlainText(text.slice(0, ocrComparisonCharCap)).toLowerCase().replace(/[\p{P}\p{S}]+/gu, ' ').split(/\s+/u).filter(Boolean)
    .slice(0, ocrComparisonWordCap)
}

/** Word-level normalized Levenshtein ratio, 0..1: 1 for the same words (and for two empty texts). */
export function ocrTextSimilarity(left: string, right: string): number {
  const a = ocrComparisonWords(left)
  const b = ocrComparisonWords(right)
  const longest = Math.max(a.length, b.length)
  if (longest === 0) return 1
  return 1 - sequenceEditDistance(a, b) / longest
}

export const isOllamaRun = (run: Pick<OcrRun, 'engine'>) => run.engine.startsWith('ollama:')

/** The run a page shows and, when the engines disagree, its review sentence. */
export type PageReading = { runIndex: number; review?: string }

/**
 * The newest Vision run, unless the newest Ollama run agrees with it (similarity at least
 * `threshold`): then the Ollama run. Disagreeing keeps Vision and asks for review; an Ollama run
 * with no Vision run to compare is shown as it is. Null when there is no run.
 */
export function choosePageReading(runs: readonly OcrRun[], threshold: number): PageReading | null {
  const vision = runs.findLastIndex((run) => run.engine === 'apple-vision')
  const ollama = runs.findLastIndex(isOllamaRun)
  if (vision < 0) return ollama < 0 ? null : { runIndex: ollama }
  if (ollama < 0) return { runIndex: vision }
  const agree = ocrTextSimilarity(runs[ollama]?.text ?? '', runs[vision]?.text ?? '') >= threshold
  return agree ? { runIndex: ollama } : { runIndex: vision, review: enginesDisagreeReason }
}
