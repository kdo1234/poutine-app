// After a commit gate passes, a status page kept outside the repo is rebuilt so it is current within seconds of
// the commit, when such a folder is configured (POUTINE_RUN_DIR). The commit lands after the hook returns, so the rebuild runs in a
// detached child that waits first. It never delays or fails the gate.
import { spawn as nodeSpawn } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { shBin } from './systemBins.mjs'

const COMMIT_LANDS_SECONDS = 3

/**
 * The main checkout, found from the repo root this file sits in (mirrors `_main_checkout` in scripts/run/runlib.py):
 * from the run folder's copy at <run dir>/tools, the sibling named like the run dir without its -run suffix; from a slot
 * worktree, the checkout its .git file points into; otherwise the root itself.
 */
export function mainCheckout(root, read = (path) => readFileSync(path, 'utf8'), isFile = (path) => statSync(path).isFile()) {
  if (basename(root) === 'tools') {
    const run = dirname(root)
    const name = basename(run)
    return join(dirname(run), name.endsWith('-run') ? name.slice(0, -'-run'.length) : name)
  }
  try {
    const gitFile = join(root, '.git')
    if (isFile(gitFile)) {
      const line = read(gitFile).trim()
      if (line.startsWith('gitdir:')) {
        const gitdir = resolve(root, line.slice('gitdir:'.length).trim())
        const marker = `${sep}.git${sep}worktrees${sep}`
        const at = `${gitdir}${sep}`.indexOf(marker)
        if (at >= 0) return gitdir.slice(0, at)
      }
    }
  } catch {
    // best-effort: no readable .git file means this is the main checkout itself
  }
  return root
}

/**
 * The folder used when POUTINE_RUN_DIR is unset (commit hooks load no shell profile): the folder named like the main
 * checkout plus -run, beside it. Same rule as DEFAULT_RUN_DIR in scripts/run/runlib.py.
 */
export function defaultRunDir(root = join(dirname(fileURLToPath(import.meta.url)), '..', '..'), read, isFile) {
  return `${mainCheckout(resolve(root), read, isFile)}-run`
}

/** The folder's `LAYOUT 2` check for POUTINE_RUN_DIR, else the default. Returns the run dir, or '' to skip. */
export function statusPageRunDir(env = process.env, { exists = existsSync, read = (path) => readFileSync(path, 'utf8') } = {}) {
  const runDir = env.POUTINE_RUN_DIR || defaultRunDir()
  if (!runDir) return ''
  const layout = join(runDir, 'LAYOUT')
  try {
    return exists(layout) && read(layout).trim() === '2' ? runDir : ''
  } catch {
    // best-effort: a layout file that cannot be read skips the status page
    return ''
  }
}

/** Starts the detached rebuild child without waiting for it; true when started, false when skipped or it could not start. */
export function refreshStatusPage(env = process.env, { spawn = nodeSpawn, exists = existsSync, read } = {}) {
  const runDir = statusPageRunDir(env, { exists, ...(read ? { read } : {}) })
  if (!runDir) return false
  const script = join(runDir, 'tools/scripts/run/plan-status.py')
  try {
    const child = spawn(shBin, ['-c', `sleep ${COMMIT_LANDS_SECONDS}; exec python3 "$1"`, 'status-page', script], {
      detached: true,
      stdio: 'ignore',
      env: { ...env, POUTINE_RUN_DIR: runDir },
    })
    child.on?.('error', () => {})
    child.unref()
    return true
  } catch {
    // best-effort: a status page child that cannot start is skipped
    return false
  }
}
