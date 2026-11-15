#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// node scripts/merge-proof.mjs --update        rewrite shared/contracts/merge/engine-hashes.json
// node scripts/merge-proof.mjs --check-commit [rev]   fail when rev (default HEAD) changed a snapshot without Snapshot-Change:
import { execFileSync } from 'node:child_process'
import { gitBin } from './lib/gitBin.mjs'
import { join } from 'node:path'
import { writeFileAtomicSync } from '../electron/atomicWrite.ts'
import { engineHashes, engineHashesPath, snapshotTrailerProblem } from './lib/mergeProof.mjs'

const root = join(import.meta.dirname, '..')
const [mode, rev = 'HEAD'] = process.argv.slice(2)
if (mode === '--update') {
  writeFileAtomicSync(join(root, engineHashesPath), `${JSON.stringify(engineHashes(root), null, 2)}\n`)
} else if (mode === '--check-commit') {
  const git = (...args) => execFileSync(gitBin, args, { cwd: root, encoding: 'utf8' })
  const files = splitLines(git('diff', '--name-only', '--no-renames', `${rev}^`, rev)).filter(Boolean)
  const problem = snapshotTrailerProblem(files, '', git('log', '-1', '--format=%(trailers:only,unfold)', rev))
  if (problem) { console.error(problem); process.exit(1) }
} else {
  console.error('usage: merge-proof.mjs --update | --check-commit [rev]'); process.exit(2)
}
