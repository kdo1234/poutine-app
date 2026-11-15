import { readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

const staleAfterMs = 24 * 60 * 60_000

/**
 * Removes `poutine-e2e-*` roots in `tmp` older than a day (L2407). A clean teardown removes its own
 * root; a crashed, killed or POUTINE_E2E_KEEP=1 run leaves it, and nothing else sweeps them. Returns the
 * names removed.
 */
export function sweepStaleE2eRoots(tmp: string, now: number = Date.now(), maxAgeMs: number = staleAfterMs): string[] {
  const removed: string[] = []
  for (const name of readdirSync(tmp)) {
    if (!name.startsWith('poutine-e2e-')) continue
    const path = join(tmp, name)
    try {
      if (now - statSync(path).mtimeMs <= maxAgeMs) continue
      rmSync(path, { recursive: true, force: true })
      removed.push(name)
    } catch {
      // best-effort: a root another run is using or already removed is left for the next sweep
    }
  }
  return removed
}
