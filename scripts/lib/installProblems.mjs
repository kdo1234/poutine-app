/**
 * The gate's install check (scripts/gate.mjs failFastChecks, id `install`): node_modules must be what
 * package-lock.json says. npm writes node_modules/.package-lock.json on every install; each package the
 * lockfile resolves must be there at the same version, or a stale install lets a generator embed an old
 * dependency version (a `generated` failure that the fix of regenerating would only hide).
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const installFix = 'run `npm ci` in this checkout (node_modules does not match package-lock.json)'

/**
 * @param {string} root the checkout
 * @param {number} [max] the most mismatches named
 * @returns {string[]} one line per problem, empty when the install matches the lockfile
 */
export function installProblems(root, max = 8) {
  const lockPath = join(root, 'package-lock.json')
  const installedPath = join(root, 'node_modules', '.package-lock.json')
  if (!existsSync(lockPath)) return ['package-lock.json is missing']
  if (!existsSync(installedPath)) return ['node_modules/.package-lock.json is missing: nothing is installed here']
  const wanted = JSON.parse(readFileSync(lockPath, 'utf8')).packages ?? {}
  const installed = JSON.parse(readFileSync(installedPath, 'utf8')).packages ?? {}
  const problems = []
  for (const [path, entry] of Object.entries(wanted)) {
    if (path === '' || entry.link || entry.optional || entry.peerOptional) continue
    const have = installed[path]
    if (!have) problems.push(`${path} ${entry.version} is in package-lock.json and not installed`)
    else if (have.version !== entry.version) problems.push(`${path} is installed at ${have.version}; package-lock.json wants ${entry.version}`)
  }
  if (problems.length <= max) return problems
  const shown = problems.slice(0, max)
  return shown.concat(`and ${problems.length - max} more`)
}
