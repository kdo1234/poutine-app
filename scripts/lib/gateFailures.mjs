// Failures first on a retry (docs/testing-strategy.md, Compact gates for agents). When a vitest
// step fails, the gate records its failing test files under node_modules/.cache/poutine-gate/
// failures/ of the worktree. The next gate there runs those files first as their own quick run;
// if one still fails the step fails at once, otherwise it runs the rest of its selection without them.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomicSync } from '../../electron/atomicWrite.ts'

function recordPath(dir, id) {
  return join(dir, `${id.replace(/[^\w.-]/gu, '_')}.json`)
}

/** The test files the last run of step `id` left failing; [] when there is none or the record is unreadable. */
export function readFailedFiles(dir, id) {
  const file = recordPath(dir, id)
  if (!existsSync(file)) return []
  try {
    const files = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(files) ? files.filter((name) => typeof name === 'string' && name) : []
  } catch {
    // best-effort: a failure record that cannot be read is empty
    return []
  }
}

/** Records the failing files of step `id` ([] after a pass), with the atomic-write owner; false when it cannot be written. */
export function recordFailedFiles(dir, id, files) {
  try {
    writeFileAtomicSync(recordPath(dir, id), `${JSON.stringify([...new Set(files)].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)), null, 2)}\n`, { mode: 0o644, fsync: false })
    return true
  } catch {
    // best-effort: recording failed files must not fail the gate
    return false
  }
}

/** The failure records of one worktree's gate cache. */
export function failureStore(dir) {
  return { read: (id) => readFailedFiles(dir, id), record: (id, files) => recordFailedFiles(dir, id, files) }
}

/**
 * The failures-first split of a step's `selected` test files: the previously failing files it
 * still selects run `first`, the `rest` after them. Null when none of them is selected now.
 */
export function failuresFirstPlan(previous, selected) {
  const chosen = new Set(selected)
  const first = [...new Set(previous)].filter((file) => chosen.has(file))
  if (!first.length) return null
  const ran = new Set(first)
  return { first, rest: selected.filter((file) => !ran.has(file)) }
}

const countsLine = /^(\d+) passed, (\d+) failed, (\d+) skipped$/u

/** Two vitest count lines added together; both joined with "; " when either is not a plain count line. */
export function sumCounts(a, b) {
  const left = countsLine.exec(a ?? '')
  const right = countsLine.exec(b ?? '')
  if (!left || !right) return [a, b].filter(Boolean).join('; ')
  const total = (index) => Number(left[index]) + Number(right[index])
  return `${total(1)} passed, ${total(2)} failed, ${total(3)} skipped`
}
