// Where a gate run keeps its logs: a private directory under the user's cache, never the shared temp.
import { chmodSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** `<home>/.cache/poutine/gate-logs`, created owner-only. `home` is the real home except in tests. */
export function gateLogRoot(home = homedir()) {
  const parent = join(home, '.cache', 'poutine')
  const dir = join(parent, 'gate-logs')
  mkdirSync(dir, { recursive: true })
  chmodSync(parent, 0o700)
  chmodSync(dir, 0o700)
  return dir
}
