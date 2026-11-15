import fs from 'node:fs'
import path from 'node:path'
import { inspect } from 'node:util'
import { expect } from 'vitest'

/**
 * Y12: a parity test records one snapshot FILE per kind (or per named piece), not one file for every kind, so
 * a kind rename or a kind-specific change is a reviewable diff of that kind's file. The files live in
 * `__snapshots__/<suite>/<group>/<key>.snap`; the snapshot-bytes ratchet (src/tests/principleRatchets.test.ts)
 * caps their total size. A file left over from a removed key fails the test, so a removed kind cannot leave a
 * stale snapshot behind.
 */
export const perKindSnapshotRoot = '__snapshots__'

/** Deterministic text for a value: keys sorted, nothing elided, `undefined` kept visible. */
function snapshotText(value: unknown): string {
  return `${inspect(value, { depth: null, sorted: true, maxArrayLength: null, maxStringLength: null, breakLength: 120 })}\n`
}

function fileNameForKey(key: string): string {
  return `${key.replace(/[^A-Za-z0-9._-]+/gu, '_')}.snap`
}

/** Records `entries`; `partial` skips the stale-file check when other tests record the rest of the group (then call `expectNoStaleSnapshots`). */
export async function expectPerKindSnapshots(testDir: string, suite: string, group: string, entries: Record<string, unknown>, partial = false): Promise<void> {
  const keys = Object.keys(entries)
  expect(new Set(keys.map(fileNameForKey)).size, `${suite}/${group}: two keys map to one snapshot file`).toBe(keys.length)
  for (const key of keys) {
    await expect(snapshotText(entries[key])).toMatchFileSnapshot(path.join(testDir, perKindSnapshotRoot, suite, group, fileNameForKey(key)))
  }
  if (!partial) expectNoStaleSnapshots(testDir, suite, group, keys)
}

export function expectNoStaleSnapshots(testDir: string, suite: string, group: string, keys: readonly string[]): void {
  const dir = path.join(testDir, perKindSnapshotRoot, suite, group)
  const wanted = new Set(keys.map(fileNameForKey))
  const stale = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => !wanted.has(name)) : []
  expect(stale, `${suite}/${group}: delete these snapshot files, no key records them`).toEqual([])
}
