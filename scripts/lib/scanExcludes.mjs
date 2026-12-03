// GH8: the ONE list of what no repo scan reads, and the one walker that applies it. eslint
// (eslint.ignores.js), vitest's exclude, check-concern-owners, check-no-compat and the principle
// ratchet walks use it directly; tsconfig.app.json / tsconfig.node.json `exclude` and the jscpd
// ignore (.jscpd.json) are JSON, so src/tests/principleRatchets.test.ts asserts they carry it.
import { execFileSync } from 'node:child_process'
import { gitBin } from './gitBin.mjs'
import { existsSync, lstatSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

/** Directory names skipped at any depth. */
export const scanExcludeDirNames = Object.freeze([
  'node_modules', '.git', '.claude', '.codex',
  // Python environments.
  '.venv', 'venv', 'site-packages', '__pycache__',
  // Package and build caches: npm, SwiftPM, Xcode.
  '.cache', '.npm', '.build', '.swiftpm', 'DerivedData', 'SourcePackages',
  // Build output and scratch.
  'dist', 'dist-electron', 'out', 'build', 'coverage', 'tmp', '.stryker-tmp',
  // Playwright output, written and deleted while e2e runs beside a scan.
  'test-results', 'playwright-report',
])

/** Vendored third-party bundles, by repo path. */
export const vendoredBundlePaths = Object.freeze([
  'public/pyodide', // the Pyodide runtime (npm run learn:vendor)
  'ios/App/App/App/public', // the web bundle cap sync copies into the iOS app
  'swift/PoutineGitCore/Sources/Clibgit2', // libgit2
  'swift/PoutineIndexCore/Sources/CSQLite', // the SQLite amalgamation (scripts/vendor-sqlite.mjs)
])

/** The same list as globs, for eslint, vitest, tsconfig and jscpd. */
export const scanExcludeGlobs = Object.freeze([
  ...scanExcludeDirNames.map((name) => `**/${name}/**`),
  ...vendoredBundlePaths.map((path) => `${path}/**`),
])

const excludedNames = new Set(scanExcludeDirNames)

/** Whether a repo-relative path lies in an excluded directory or a vendored bundle. */
export function isScanExcluded(rel) {
  const parts = rel.split('/')
  return parts.some((part) => excludedNames.has(part))
    || vendoredBundlePaths.some((path) => rel === path || rel.startsWith(`${path}/`))
}

/** The repo-relative files git tracks or would track (`git ls-files -co --exclude-standard`), or null outside a git repo. */
export function trackedOrUntrackedFiles(root) {
  // A root without its own .git (a fixture tree) has no list: skip the git process the answer would cost.
  if (!existsSync(join(root, '.git'))) return null
  try {
    const out = execFileSync(gitBin, ['-C', root, 'ls-files', '-co', '--exclude-standard', '-z'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
    return new Set(out.split('\0').filter(Boolean))
  } catch {
    // best-effort: outside a git repo there is no tracked-file list
    return null
  }
}

/**
 * Every file under `roots` (repo-relative directories of `root`) that the list does not exclude,
 * as `{ path, rel, ext }`. `skipDirNames` adds a caller's own skips (fixture folders); symlinks are
 * never followed; a missing root is skipped. In a git repo only files git tracks or would track are
 * read, so a stale git-ignored build output never fails a check.
 */
export function* walkRepoFiles(root, roots, { extensions = null, skipDirNames = [] } = {}) {
  const skip = new Set([...scanExcludeDirNames, ...skipDirNames])
  const readable = trackedOrUntrackedFiles(root)
  function* walk(dir) {
    let names
    try {
      names = readdirSync(dir)
    } catch {
      // best-effort: a directory that cannot be listed is skipped
      return
    }
    for (const name of names) {
      if (skip.has(name)) continue
      const path = join(dir, name)
      const rel = relative(root, path).split('\\').join('/')
      if (vendoredBundlePaths.includes(rel)) continue
      let info
      try {
        info = lstatSync(path)
      } catch {
        // best-effort: a path that cannot be stated is skipped
        continue
      }
      if (info.isSymbolicLink()) continue
      if (info.isDirectory()) {
        yield* walk(path)
        continue
      }
      if (!info.isFile()) continue
      if (readable && !readable.has(rel)) continue
      const dot = name.lastIndexOf('.')
      const ext = dot === -1 ? '' : name.slice(dot)
      if (extensions && !extensions.has(ext)) continue
      yield { path, rel, ext }
    }
  }
  for (const name of roots) yield* walk(name === '.' ? root : join(root, name))
}
