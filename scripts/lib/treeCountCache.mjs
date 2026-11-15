/**
 * Syntax-tree counts of one source file, kept by the hash of its path and text (TEST-WAITS). The
 * RAT-1 bans test parses every file in the repo; on a loaded machine that CPU work alone ran past
 * the test's timeout. With the counts on disk a commit re-parses only the files it changed.
 *
 * `salt` names what the counts were made by (the counter module and what it imports). A store with another salt is ignored, so a changed
 * counter or TypeScript version counts every file again and no count outlives its counter.
 * A missing, corrupt or unwritable store is only a slower run: it never fails a test.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeFileAtomicSync } from '../../electron/atomicWrite.ts'

/** The store of the principle ratchets, in the gate's cache: a gate worktree links that folder. */
export const treeCountCacheFile = 'node_modules/.cache/poutine-gate/tree-counts.json'

function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

/**
 * The salt of the counters in `entry` and every module it imports by a relative path.
 * @param {{ entry: string, extra: string }} input
 */
export function treeCountSalt({ entry, extra }) {
  const seen = new Set()
  const visit = (file) => {
    if (seen.has(file)) return
    seen.add(file)
    for (const [, specifier] of readFileSync(file, 'utf8').matchAll(/^(?:import|export)\b[^'"]*?from\s+'(\.[^']+)'/gmu)) visit(join(dirname(file), specifier))
  }
  visit(entry)
  return sha256([extra, ...[...seen].toSorted((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)).map((file) => `${file}\0${readFileSync(file, 'utf8')}`)].join('\0'))
}

function readStore(file, salt) {
  try {
    const stored = JSON.parse(readFileSync(file, 'utf8'))
    return stored?.salt === salt && stored.counts && typeof stored.counts === 'object' ? stored.counts : {}
  } catch {
    // best-effort: a count cache that cannot be read starts empty
    return {}
  }
}

/**
 * @param {{ file: string, salt: string }} input
 */
export function openTreeCountCache({ file, salt }) {
  const stored = readStore(file, salt)
  /** @type {Record<string, unknown>} */
  const used = {}
  const stats = { reused: 0, counted: 0 }
  return {
    stats,
    /**
     * @template T
     * @param {string} rel
     * @param {string} text
     * @param {() => T} count
     * @returns {T}
     */
    counts(rel, text, count) {
      const key = sha256(`${rel}\0${text}`)
      if (Object.hasOwn(stored, key)) {
        stats.reused += 1
        used[key] = stored[key]
        return /** @type {T} */ (stored[key])
      }
      stats.counted += 1
      const counted = count()
      used[key] = counted
      return counted
    },
    /** Writes what this run used, so a deleted file's or an old text's counts leave the store. */
    save() {
      if (stats.counted === 0 && Object.keys(used).length === Object.keys(stored).length) return
      try {
        writeFileAtomicSync(file, JSON.stringify({ salt, counts: used }))
      } catch {
        // best-effort: A slower next run, nothing more.
      }
    },
  }
}
