#!/usr/bin/env node
// The gate's sca step: OSV-Scanner (`osv-scanner <args>`) with the network checked first. OSV-Scanner reads its
// advisories from api.osv.dev and has no offline path here, so with no network the step fails at once, names itself
// and the cause, and exits 75 (an infrastructure failure, scripts/lib/infraFailure.mjs) instead of a bare scanner error.
//   node scripts/osv-check.mjs <osv-scanner arguments>
import { existsSync } from 'node:fs'
import { parse, relative, resolve, isAbsolute, join } from 'node:path'
import { infrastructureExitCode } from './lib/infraFailure.mjs'
import { offlineCause } from './lib/networkProbe.mjs'
import { runWithTimeout } from './lib/runWithTimeout.mjs'

const osvHost = 'api.osv.dev'

/**
 * The scan target must be the tree under test. Returns [args with a recursive directory made absolute, problem]:
 * a problem when the directory or a -L lockfile is the filesystem root or outside `cwd`, or a recursive scan
 * finds no package-lock.json in its directory (the scanner would walk, then exit 128 on "No package sources").
 */
export function scanTarget(args, cwd = process.cwd()) {
  const root = resolve(cwd)
  if (root === parse(root).root) return [args, `the sca step would scan the filesystem root (${root}); run it from the worktree root`]
  const inside = (path) => { const rel = relative(root, resolve(root, path)); return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)) }
  const out = [...args]
  const at = out.indexOf('--recursive')
  if (at >= 0) {
    const dir = out[at + 1] ?? '.'
    if (!inside(dir)) return [args, `the sca step would scan ${resolve(root, dir)}, outside the tree under test ${root}`]
    const absolute = resolve(root, dir)
    if (!existsSync(join(absolute, 'package-lock.json'))) return [args, `the sca step found no package-lock.json in ${absolute}; it scans only the tree under test`]
    out[at + 1] = absolute
  }
  for (let index = 0; index < out.length - 1; index++) {
    if (out[index] === '-L' && !inside(out[index + 1])) return [args, `the sca step would scan ${resolve(root, out[index + 1])}, outside the tree under test ${root}`]
  }
  return [out, null]
}

/** The step's exit code: 75 with a message naming the cause when offline, else the scanner's own. */
export async function osvCheck(args, { probe = offlineCause, run = (runArgs) => runWithTimeout('osv-scanner', runArgs, { timeoutMs: 10 * 60_000, label: 'osv-scanner' }), log = console.error, cwd = process.cwd() } = {}) {
  const [scanArgs, problem] = scanTarget(args, cwd)
  if (problem !== null) {
    log(`osv-check: ${problem}`)
    return 1
  }
  const cause = await probe(osvHost)
  if (cause !== null) {
    log(`infrastructure: the sca step (osv-scanner) needs ${osvHost} and has no network (${cause}); run it online`)
    return infrastructureExitCode
  }
  const result = await run(scanArgs)
  return result.status ?? 1
}

if (import.meta.main) process.exitCode = await osvCheck(process.argv.slice(2))
