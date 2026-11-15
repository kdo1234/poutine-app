#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// `npm run ratchets:measure`: re-pins every ratchet from a measurement, for the merge agent once per batch
// (branches never edit pins by hand). Size pins (scripts/lib/ratchetPins.mjs) take their measured value, up or
// down; strict pins that fell are lowered, and a strict pin is never raised. It runs
//   src/tests/principleRatchets.test.ts, src/tests/kindBranchGuard.test.ts
//   and src/tests/sourceReadingTestsPolicy.test.ts with UPDATE_RATCHETS=1
//                                 config/principle-ratchets.json (+ its doc lines in docs/technical-guide.md),
//                                 config/duplication-baseline.json
//   node scripts/check-concern-owners.mjs --measure             config/concern-owner-allowlist.json
// and prints one line per changed pin. It exits 1 when a step fails, e.g. a strict ratchet rose: fix that code.
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pinChanges, pinFiles, readPinFiles } from './lib/ratchetPins.mjs'

export const measureSteps = [
  { label: 'principle ratchets and duplication', args: ['node_modules/vitest/vitest.mjs', 'run', 'src/tests/principleRatchets.test.ts', 'src/tests/kindBranchGuard.test.ts', 'src/tests/sourceReadingTestsPolicy.test.ts'], env: { UPDATE_RATCHETS: '1' } },
  { label: 'concern-owner allowlist', args: ['scripts/check-concern-owners.mjs', '--measure'] },
]

/** One line per changed pin across the measured pin files. */
export function measuredChanges(before, after) {
  return ['principle', 'duplication', 'concerns'].flatMap((key) => pinChanges(pinFiles[key], before[key], after[key]))
}

if (import.meta.main) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const before = readPinFiles(root)
  const failed = []
  for (const step of measureSteps) {
    const r = spawnSync(process.execPath, step.args, { cwd: root, env: { ...process.env, ...step.env }, encoding: 'utf8' })
    if (r.status !== 0) failed.push(`${step.label}: exit ${r.status}\n${splitLines(`${r.stdout}${r.stderr}`).filter((l) => /FAIL|rose|×|problem|Error/u.test(l)).slice(0, 20).join('\n')}`)
  }
  const changes = measuredChanges(before, readPinFiles(root))
  for (const line of changes) console.log(line)
  console.log(`ratchets:measure: ${changes.length} pin(s) changed`)
  if (failed.length) {
    console.error(`ratchets:measure: ${failed.length} step(s) failed (a strict ratchet that rose needs a code fix, not a pin):\n${failed.join('\n')}`)
    process.exit(1)
  }
}
