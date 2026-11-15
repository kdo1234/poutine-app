#!/usr/bin/env node
// Proves a guard test fails on a planted violation: applies a mutation to a source file, runs the
// guard tests (expecting FAIL), and always restores the file byte for byte.
//
//   node scripts/mutation-check.mjs <file> --search <text> --replace <text> -- <test files...>
//   node scripts/mutation-check.mjs <file> --transform <mutate.mjs> -- <test files...>
//
// --search/--replace is a literal replacement; the search text must occur exactly once.
// --transform names an ES module whose default export maps the old source text to the new text.
// Several test files after -- run in ONE vitest call, each named literally: caught if any of them fails on the
// plant, missed if none does, invalid if a named file does not exist or the run has a tool or build error.
// --command "<cmd>" replaces the default test command (npx vitest run, worker count from free cores).
// --swift <package dir> --filter <TestName> runs a Swift package's tests through scripts/heavy-run.sh.
// Exit 0: guard caught it (a test ran and failed). Exit 1: guard missed it (tests passed). Exit 2: refused,
// the mutation did not apply, or "mutation run invalid" (a build or tool error, nothing ran): never caught.
// The details are in scripts/lib/mutation-check.mjs.
import { defaultRunTests, parseArgs, runMutationCheck } from './lib/mutation-check.mjs'

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`mutation-check: ${error.message}`)
    console.error('usage: node scripts/mutation-check.mjs <file> (--search A --replace B | --transform mutate.mjs) [--command CMD | --swift <dir> --filter <name>] -- <test files...>')
    process.exit(2)
  }
  try {
    const { outcome } = await runMutationCheck(options, { runTests: defaultRunTests(options) })
    if (outcome === 'invalid') {
      console.error(`mutation run invalid: the run failed without a test failing (a build error, a tool error, or no test ran), so it proves nothing; ${options.file} restored`)
      process.exit(2)
    }
    console.log(outcome === 'caught'
      ? `PASS: guard caught it (tests failed on the planted violation); ${options.file} restored`
      : `FAIL: guard missed it (tests still pass with the violation planted); ${options.file} restored`)
    process.exit(outcome === 'caught' ? 0 : 1)
  } catch (error) {
    console.error(`mutation-check: ${error.message}`)
    process.exit(2)
  }
}

await main()
