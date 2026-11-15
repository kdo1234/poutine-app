// Whether a package.json change can affect every test (the commit gate then runs the whole suite).
// Only the keys the tests depend on widen; build.*, description, version, productName and the like
// select nothing. A package.json that cannot be read or parsed widens.
import { execFileSync } from 'node:child_process'
import { gitBin } from './gitBin.mjs'

/** Top-level keys whose change can alter how any test resolves or runs. */
export const wideningKeys = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides', 'type', 'imports', 'exports', 'main', 'workspaces', 'vitest', 'scripts']

const differs = (a, b) => JSON.stringify(a) !== JSON.stringify(b)

/** True when the change from package.json text `before` to `after` touches a key the tests depend on. */
export function packageJsonWidens(before, after) {
  let from
  let to
  try {
    from = JSON.parse(before)
    to = JSON.parse(after)
  } catch {
    // best-effort: a package.json that cannot be parsed widens the gate
    return true
  }
  if (!from || !to || typeof from !== 'object' || typeof to !== 'object') return true
  return wideningKeys.some((key) => differs(from[key], to[key]))
}

const git = (repo, args) => execFileSync(gitBin, args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 })

/**
 * `packageJsonWidens` over the change being gated: on the hook's snapshot commit the parent against
 * the snapshot, otherwise HEAD against the index. Any git failure widens.
 */
export function gitPackageJsonWidens(repo, snapshotSubject) {
  try {
    const onSnapshot = git(repo, ['log', '-1', '--format=%s']).startsWith(snapshotSubject)
    return packageJsonWidens(git(repo, ['show', onSnapshot ? 'HEAD^:package.json' : 'HEAD:package.json']), git(repo, ['show', onSnapshot ? 'HEAD:package.json' : ':package.json']))
  } catch {
    // best-effort: a git failure widens the gate
    return true
  }
}
