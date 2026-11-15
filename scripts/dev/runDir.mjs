// The run folder beside a checkout holds rules/task-rules.md. POUTINE_RUN_DIR names it when set.
// Otherwise it is the one sibling of repoRoot that has that file. Several siblings, or none, is null:
// a caller uses a temp directory rather than a home-directory path.
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** The run folder for `repoRoot`, or null when it is not named and not exactly one sibling. */
export function runDirBeside(repoRoot, { env = process.env, listDir = readdirSync, exists = existsSync } = {}) {
  if (env.POUTINE_RUN_DIR) return env.POUTINE_RUN_DIR
  let names
  try {
    names = listDir(join(repoRoot, '..'))
  } catch {
    // best-effort: a parent that cannot be listed is not a run folder, so the caller uses a temp dir
    return null
  }
  const found = names.filter((name) => exists(join(repoRoot, '..', name, 'rules', 'task-rules.md'))).sort()
  return found.length === 1 ? join(repoRoot, '..', found[0]) : null
}
