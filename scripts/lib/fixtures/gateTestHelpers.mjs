// Shared setup of the gate tests that start processes: fixture vitest pieces (vitestWatch.test.mjs,
// gateFailures.test.mjs) and runs whose process group must never outlive the process that started
// them (groupLeader.test.mjs, runWithTimeout.test.mjs, heavy-run.test.mjs).
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { stopLeftoverGroups, withVitestWatch } from '../../gate.mjs'
import { groupAlive, killProcessGroup } from '../runWithTimeout.mjs'

/**
 * A node `-e` body that prints its process group id, starts a grandchild that ignores SIGTERM and
 * idles: the shape that once outlived its parent (the step itself ends on SIGTERM, its child does not).
 */
export const stubbornScript = [
  "const { execFileSync, spawn } = require('node:child_process')",
  "console.log(execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim())",
  "spawn(process.execPath, ['-e', \"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)\"], { stdio: 'ignore' })",
  'setInterval(() => {}, 1000)',
].join(';')

/** The first number `child` prints on stdout (the group id stubbornScript prints). */
export function firstPrintedNumber(child) {
  return new Promise((resolveNumber, reject) => {
    let text = ''
    child.stdout.on('data', (chunk) => {
      text += chunk
      const match = /(?<!\d)(\d+)[^\S\n]*\n/u.exec(text)
      if (match) resolveNumber(Number(match[1]))
    })
    child.once('exit', () => reject(new Error(`exited before printing a number: ${text}`)))
  })
}

/**
 * Starts `command args` (a parent that prints the group id of the run it starts), SIGKILLs it once
 * that group is alive, and expects no process of the group to be left within 5 s.
 */
export async function expectGroupEndsWithKilledParent(command, args, { cwd, env, groups } = {}) {
  const parent = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'inherit'] })
  const pgid = await firstPrintedNumber(parent)
  groups?.add(pgid)
  expect(groupAlive(pgid)).toBe(true)
  parent.kill('SIGKILL')
  await vi.waitFor(() => expect(groupAlive(pgid)).toBe(false), { timeout: 5_000, interval: 100 })
  return pgid
}

/** Groups a test started: `leftovers()` kills the ones still alive and returns them (for afterEach). */
export function groupTracker() {
  const groups = new Set()
  return {
    add: (pgid) => groups.add(pgid),
    leftovers() {
      const alive = [...groups].filter(groupAlive)
      for (const pgid of alive) killProcessGroup(pgid)
      groups.clear()
      return alive
    },
  }
}

/**
 * A watched vitest piece over `files` of the fixture `config`, built like the gate's own
 * (withVitestWatch): dot and JSON reporters, the JSON in `dir`. `summarize(report, result)` gets
 * the parsed JSON report; `rerunTail` follows the files of a rerun; other options go on the piece.
 */
export function fixtureVitestPiece(dir, config, files, { summarize, rerunTail = [], ...piece }) {
  const json = join(dir, 'vitest.json')
  const base = ['node_modules/vitest/vitest.mjs', 'run', '--config', config]
  return withVitestWatch(dir, {
    id: 'vitest',
    ...piece,
    command: process.execPath,
    args: [...base, ...files, '--reporter=dot', '--reporter=json', `--outputFile.json=${json}`],
    summarize: (result) => summarize(JSON.parse(readFileSync(json, 'utf8')), result),
  }, json, (rest) => [...base, ...rest, ...rerunTail])
}

/**
 * For afterEach: fails when any process group the gate's run() started, or one `groups` (a
 * groupTracker) holds, outlived the test; each such group is killed.
 */
export async function expectNoLeftoverGroups(groups = null, what = 'a fixture process') {
  expect([...await stopLeftoverGroups(8_000), ...(groups?.leftovers() ?? [])], `${what} outlived its test`).toEqual([])
}
