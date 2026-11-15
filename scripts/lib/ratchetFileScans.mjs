import { splitLines } from './splitLines.mjs'
/**
 * The per-file scans behind the commit gate's fail-fast ratchet check (scripts/lib/failFast.mjs): for the
 * ratchets that rise most often while editing, where in ONE file the ratchet's count comes from. The check runs
 * a scan only on a changed file that matches the ratchet's `applies`, on the file at the base commit and now, so
 * a rise is named with its file and line in milliseconds, with no repo-wide measure. src/tests/principleRatchets.test.ts
 * measures the same names over the whole repo (the parity tests in ratchetFileScans.test.mjs hold them equal). */
import { isPlannedTest } from './plannedTest.mjs'
import { pythonExceptPassLines, swallowedErrorLines, swiftTryQuestionLines } from './swallowedErrors.mjs'
import { thenOutsideLazyImportLines } from './thenCalls.mjs'

const lineOf = (text, index) => splitLines(text.slice(0, index)).length

const isTest = (rel) => /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(rel) || /(?:^|\/)(?:tests?|Tests?)\//u.test(rel)

const isProdScript = (rel) => /^(?:src|electron|scripts|shared|sandbox|ios|mac|swift)\/.*\.(?:tsx?|jsx?|[cm]js)$/u.test(rel) && !rel.includes('.generated.') && !isTest(rel)

const regexLines = (pattern) => (text) => {
  const lines = []
  for (const match of text.matchAll(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`))) lines.push(lineOf(text, match.index))
  return lines
}

/** Every line of the file counts, as the line-count pins do. */
const everyLine = (text) => {
  if (!text) return []
  const rows = splitLines(text)
  if (text.endsWith('\n')) rows.pop()
  return rows.map((_, index) => index + 1)
}

/** @type {{ name: string, applies: (rel: string) => boolean, lines: (text: string, rel: string) => number[] }[]} */
export const ratchetFileScans = [
  { name: 'app-tsx-lines', applies: (rel) => rel === 'src/App.tsx', lines: everyLine },
  { name: 'then-outside-lazy-import', applies: (rel) => /^(?:src|electron)\/.*\.tsx?$/u.test(rel), lines: (text, rel) => thenOutsideLazyImportLines(text, rel) },
  { name: 'empty-catch', applies: isProdScript, lines: (text, rel) => swallowedErrorLines(text, rel).emptyCatch },
  { name: 'catch-default-return', applies: isProdScript, lines: (text, rel) => swallowedErrorLines(text, rel).catchDefaultReturn },
  { name: 'noop-promise-catch', applies: isProdScript, lines: (text, rel) => swallowedErrorLines(text, rel).noopPromiseCatch },
  { name: 'swift-try-question', applies: (rel) => /^(?:ios|mac|swift)\/.*\.swift$/u.test(rel) && !rel.includes('.generated.') && !isTest(rel), lines: swiftTryQuestionLines },
  { name: 'python-except-pass', applies: (rel) => /^(?:python|sandbox|scripts)\/.*\.py$/u.test(rel) && !isPlannedTest(rel), lines: pythonExceptPassLines },
  { name: 'playwright-wait-for-timeout', applies: (rel) => /\.[cm]?[jt]sx?$/u.test(rel) && isTest(rel), lines: regexLines(/\bwaitForTimeout\s*\(/u) },
]

/** The 1-based lines `git diff -U0` reports as added in a file, from its diff text. @param {string} diff */
export function addedLinesOfDiff(diff) {
  const added = new Set()
  for (const match of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gmu)) {
    const count = match[2] === undefined ? 1 : Number(match[2])
    for (let index = 0; index < count; index += 1) added.add(Number(match[1]) + index)
  }
  return added
}

/**
 * The ratchets a change raised: one entry per scan that counts more in `after` than in `before`, with the
 * lines of `after` that carry the extra count. `added` (addedLinesOfDiff) narrows them to the lines the change
 * wrote; without it, to the sites whose text the old file did not have.
 * @param {string} rel @param {string} before @param {string} after @param {Set<number>} [added]
 */
export function ratchetRises(rel, before, after, added) {
  const rises = []
  for (const scan of ratchetFileScans) {
    if (!scan.applies(rel)) continue
    const was = scan.lines(before, rel)
    const now = scan.lines(after, rel)
    if (now.length <= was.length) continue
    let lines = added ? now.filter((line) => added.has(line)) : []
    if (!added) {
      const oldRows = splitLines(before)
      const rows = splitLines(after)
      const budget = new Map()
      for (const line of was) budget.set((oldRows[line - 1] ?? '').trim(), (budget.get((oldRows[line - 1] ?? '').trim()) ?? 0) + 1)
      lines = now.filter((line) => {
        const key = (rows[line - 1] ?? '').trim()
        const left = budget.get(key) ?? 0
        if (left > 0) { budget.set(key, left - 1); return false }
        return true
      })
    }
    if (lines.length === 0) lines = now.slice(was.length)
    rises.push({ name: scan.name, rel, from: was.length, to: now.length, lines: lines.slice(0, 5) })
  }
  return rises
}

/**
 * The ratchet check of the gate's fail-fast stage: only the ratchets whose scan applies to a changed file are
 * measured, and only on that file at `base` and now. A rise names the ratchet, the file and the lines that raised
 * it; a size ratchet (config/ratchet-policy.json `size`) only warns, a strict one fails. `git(args)` resolves to
 * `{ code, stdout }`; `read(rel)` is the file now. Nothing here is a repo-wide measure.
 * @param {{ files: string[], base?: string, git: (args: string[]) => Promise<{ code: number | null, stdout: string }>, read: (rel: string) => string, applies?: (scan: { applies: (rel: string) => boolean }, rel: string) => boolean }} options
 */
export async function ratchetStep({ files, base = 'HEAD', git, read, applies = (scan, rel) => scan.applies(rel) }) {
  const size = new Set(JSON.parse(read('config/ratchet-policy.json')).size)
  const failures = []
  const warnings = []
  for (const file of files) {
    if (!ratchetFileScans.some((scan) => applies(scan, file))) continue
    const tracked = (await git(['cat-file', '-e', `${base}:${file}`])).code === 0
    const before = tracked ? (await git(['show', `${base}:${file}`])).stdout : ''
    const added = tracked ? addedLinesOfDiff((await git(['diff', '-U0', base, '--', file])).stdout) : undefined
    for (const rise of ratchetRises(file, before, read(file), added)) {
      const text = `ratchet \`${rise.name}\` rose ${rise.from} -> ${rise.to} in ${rise.rel}: line ${rise.lines.join(', ')}`
      if (size.has(rise.name)) warnings.push(`${text} (size pin: warning only)`)
      else failures.push(text)
    }
  }
  return { ok: failures.length === 0, text: failures.join('\n'), warnings }
}
