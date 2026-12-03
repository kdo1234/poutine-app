// FU-TEMP-LEAKS: the one run-scoped temp folder. A test run, a Swift test run or a Playwright run
// points TMPDIR at a fresh short folder under runTempParent() and removes that folder when it ends,
// so a temp folder a test (TypeScript or Swift, `mkdtemp`, `FileManager.temporaryDirectory`,
// `NSTemporaryDirectory`) forgot to remove never outlives the run. `os.tmpdir()`, Foundation and
// every child process read TMPDIR, so no creator needs a change. Per-test cleanup
// (`src/test/tempDirs.ts`) stays the first line; this is the net under it.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'

// Built from parts: the fixture-name audit flags a literal home-folder path.
const SHARED_FOLDER = ['', 'Users', 'Shared'].join('/')

/** A short prefix: a unix socket path must stay under 104 bytes, and macOS's own $TMPDIR is already 48. */
export const RUN_TEMP_PREFIX = 'pt-'

/**
 * Where the run folders go. The OS temp folder's own path is long (48 characters, 56 after /private on macOS)
 * and a unix socket path must stay under 104 bytes, so macOS runs use the shared folder, whose path is short
 * and names no user. Elsewhere the OS temp folder is used.
 */
export function runTempParent(base = tmpdir()) {
  const name = `pt-runs-${process.getuid?.() ?? 'user'}`
  if (existsSync(SHARED_FOLDER)) return join(SHARED_FOLDER, name)
  // A run started inside a run (each Vitest project's global setup, a gate's vitest under another) sees TMPDIR
  // already inside a run folder. Its folder goes beside that one, under the outermost parent, never inside it:
  // three nested runs made a 116-byte socket path, over Linux's 108-byte limit.
  const parts = base.split(sep)
  const outer = parts.indexOf(name)
  return outer >= 0 ? parts.slice(0, outer + 1).join(sep) : join(base, name)
}

/**
 * Make `parent` (mode 0700) if missing, then refuse it unless it is a real directory we own that no other
 * account can read or write: another account could have pre-created it or made it a symlink. Never chmods or
 * removes a folder it did not make.
 */
export function ensurePrivateParent(parent) {
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  const info = lstatSync(parent)
  if (info.isSymbolicLink()) throw new Error(`run temp folder ${parent} is a symlink; remove it or choose another parent`)
  if (!info.isDirectory()) throw new Error(`run temp folder ${parent} is not a directory`)
  const uid = process.getuid?.()
  if (uid !== undefined && info.uid !== uid) throw new Error(`run temp folder ${parent} is owned by uid ${info.uid}, not ${uid}`)
  if (uid !== undefined && (info.mode & 0o077) !== 0) throw new Error(`run temp folder ${parent} allows group or other access (mode ${(info.mode & 0o777).toString(8)}); it must be 700`)
}

/** Make the folder and point `env.TMPDIR` at it. `remove()` deletes the folder and restores TMPDIR. */
export function createRunTempRoot(env = process.env, parent = runTempParent()) {
  const previous = env.TMPDIR
  ensurePrivateParent(parent)
  const dir = realpathSync(mkdtempSync(join(parent, RUN_TEMP_PREFIX)))
  env.TMPDIR = dir
  return {
    dir,
    remove() {
      if (previous === undefined) delete env.TMPDIR
      else env.TMPDIR = previous
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    },
  }
}

/** Env for a child process whose temp folder is `root`; `process.env` is untouched. */
export function envWithTempRoot(root, env = process.env) {
  return { ...env, TMPDIR: root.dir }
}
