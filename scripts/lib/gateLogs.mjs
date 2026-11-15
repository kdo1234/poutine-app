// GH11: the gate's log dirs (<home>/.cache/poutine/gate-logs/<worktree>-<ISO time>, scripts/lib/gateLogRoot.mjs) are kept for the last
// 10 runs of each worktree, and besides those the last 5 that hold a stall or a dead test thread
// (scripts/lib/stallReport.mjs holdsStallEvidence), so a stall's samples outlive later runs. Pruning deletes only this worktree's own older dirs, matched by
// the exact name the gate gives them; every other entry in the log root is left alone.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { removeTreeSync } from '../../electron/atomicWrite.ts'
import { holdsStallEvidence } from './stallReport.mjs'

export const gateLogsKept = 10
export const stallLogsKept = 5

/** The dir name the gate gives a run of `worktree` started at `date`. */
export function gateLogDirName(worktree, date = new Date()) {
  return `${worktree}-${date.toISOString().replace(/[:.]/gu, '-')}`
}

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

/**
 * Removes `worktree`'s oldest log dirs under `logRoot` so that, with the run about to start,
 * `keep` remain, not counting the newest `keepStalls` that hold stall evidence (kept as well).
 * Returns the names it removed.
 */
export function pruneGateLogs(logRoot, worktree, keep = gateLogsKept, keepStalls = stallLogsKept) {
  const own = new RegExp(`^${escaped(worktree)}-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z$`, 'u')
  let names
  try {
    names = readdirSync(logRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory() && own.test(entry.name)).map((entry) => entry.name)
  } catch {
    // best-effort: a log root that cannot be listed has nothing to prune
    return []
  }
  const stalls = new Set(names.filter((name) => holdsStallEvidence(join(logRoot, name))).sort().slice(-keepStalls))
  const rotating = names.filter((name) => !stalls.has(name)).sort()
  const stale = rotating.slice(0, Math.max(0, rotating.length - (keep - 1)))
  for (const name of stale) removeTreeSync(join(logRoot, name))
  return stale
}
