// The one owner of the small helpers the repo's scripts each used to redefine: a sleep, a JSON file
// read, the value after a command-line flag, and an `xcrun simctl` command step. A script imports them;
// a new local copy of any of them is a second owner.
import { readFileSync } from 'node:fs'

/** Resolves after `ms` milliseconds. */
export const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

/** Reads and parses a JSON file. */
export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))

/** The argument after `flag` in `argv`, or undefined when the flag is absent or last. */
export function argValue(argv, flag) {
  const index = argv.indexOf(flag)
  return index >= 0 ? argv[index + 1] : undefined
}

/** A command step running `xcrun simctl <args>` (the step shape of scripts/native-nightly.mjs). */
export const simctlStep = (args, timeoutMs) => ({ command: 'xcrun', args: ['simctl', ...args], timeoutMs })
