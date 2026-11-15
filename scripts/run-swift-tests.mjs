#!/usr/bin/env node
// `npm run swift:test`: SwiftFormat check, SwiftLint, then `swift test` for every tested package.
// The commit gate passes `--packages a,b` (only those; empty: none) and `--no-lint` for the
// packages a change can affect (scripts/lib/swiftSelection.mjs). Every step runs even after one
// fails, its output streaming as it comes; the end lists PASS/FAIL per step and the exit is 1
// when any failed. A failed test is never rerun here (SWIFT-RETRY): a rerun exiting 0 hid real failures.
import { childEnvForSwiftStep } from './lib/lineBuffer.mjs'
import { createRunTempRoot, envWithTempRoot } from './lib/runTempRoot.mjs'
import { swiftStepLabel, swiftTestCommands } from './lib/swiftSelection.mjs'
import { runWatchedStep as runStep } from './lib/swiftTestWatchdog.mjs'

let commands
try {
  commands = swiftTestCommands(process.argv.slice(2))
} catch (error) {
  console.error(`run-swift-tests: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(64)
}

const outcomes = []
// FU-TEMP-LEAKS: every step's TMPDIR is one folder removed at the end, whatever the tests forgot to remove.
const tempRoot = createRunTempRoot({})
process.on('exit', () => tempRoot.remove())
for (const [command, args] of commands) {
  console.log(`\n> ${command} ${args.join(' ')}`)
  const label = swiftStepLabel(command, args)
  const env = childEnvForSwiftStep(command, args, envWithTempRoot(tempRoot))
  const started = Date.now()
  const result = await runStep(command, args, env, label ?? command)
  if (label) outcomes.push({ label, ok: !result.error && result.status === 0, seconds: Math.round((Date.now() - started) / 1000), stopped: result.stopped })
  // A setup step (the scratch directory) that fails leaves nothing to run.
  else if (result.error || result.status !== 0) process.exit(result.status ?? 1)
}

if (outcomes.length) {
  console.log('\nrun-swift-tests:')
  for (const outcome of outcomes) console.log(`${outcome.ok ? 'PASS' : 'FAIL'} ${outcome.label} (${outcome.seconds} s)${outcome.stopped ? ` stopped: ${outcome.stopped}` : ''}`)
}
process.exit(outcomes.every((outcome) => outcome.ok) ? 0 : 1)
