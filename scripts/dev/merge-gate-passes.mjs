#!/usr/bin/env node
// scripts/dev/merge-gate-passes.mjs --into <passes dir> <passes dir>...: copies the test file passes recorded in other
// worktrees' gate pass stores (node_modules/.cache/poutine-gate/passes) into one, so a landing that stacks branches checked in
// several worktrees reuses what each commit gate proved. A pass is keyed on content (scripts/lib/gatePasses.mjs): a key that
// no longer matches the stacked tree is never found, so the gate runs that test file again. Prints the number added.
import { mergeTestFilePasses } from '../lib/gatePasses.mjs'

const args = process.argv.slice(2)
const at = args.indexOf('--into')
if (at < 0 || !args[at + 1]) {
  console.error('usage: merge-gate-passes.mjs --into <passes dir> <passes dir>...')
  process.exit(64)
}
const into = args[at + 1]
const from = args.filter((_, index) => index !== at && index !== at + 1)
console.log(mergeTestFilePasses(into, from))
