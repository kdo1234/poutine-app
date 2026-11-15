#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// Reports the invariant violations a dev/test run of the app recorded in a vault's runtime
// diagnostics log (.poutine/diagnostics/runtime-debug.jsonl, category "invariant";
// src/app/devInvariants.ts, electron/devInvariants.ts). Exit code 1 when there are any.
//
//   npm run invariants:check -- --vault DIR                 a desktop/dev:temp vault
//   npm run invariants:check -- --simulator UDID|booted     every vault in the iOS app's data container
//        [--bundle app.poutine.mobile] [--since 2026-09-28T10:00:00Z] [--json]
//
// Simulator verification: run the dev-bundled app (monitors are on in dev builds), exercise
// it, then run this against the simulator; it never boots, opens or attaches anything.
import { spawnSync } from 'node:child_process'
import { xcrunBin } from './lib/systemBins.mjs'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const flag = (name) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
const since = flag('--since') ? Date.parse(flag('--since')) : null
const asJson = args.includes('--json')

function usage(message) {
  console.error(`${message}\nUsage: npm run invariants:check -- --vault DIR | --simulator UDID|booted [--bundle ID] [--since ISO] [--json]`)
  process.exit(2)
}

/** Every runtime-debug.jsonl under `dir` (skipping .git and node_modules). */
function diagnosticsLogsUnder(dir, depth = 0) {
  if (depth > 8 || !existsSync(dir)) return []
  const logs = []
  for (const name of readdirSync(dir)) {
    if (name === '.git' || name === 'node_modules') continue
    const path = join(dir, name)
    const stats = statSync(path)
    if (stats.isDirectory()) logs.push(...diagnosticsLogsUnder(path, depth + 1))
    else if (name === 'runtime-debug.jsonl' && path.includes(join('.poutine', 'diagnostics'))) logs.push(path)
  }
  return logs
}

function simulatorDataContainer(device, bundle) {
  const result = spawnSync(xcrunBin, ['simctl', 'get_app_container', device, bundle, 'data'], { encoding: 'utf8', timeout: 30_000 })
  if (result.status !== 0) usage(`Could not find ${bundle} on simulator ${device}: ${(result.stderr || result.error?.message || '').trim()}`)
  return result.stdout.trim()
}

function report(error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}

try {
  const vault = flag('--vault')
  const simulator = flag('--simulator')
  let logs
  if (vault) {
    const path = join(vault, '.poutine', 'diagnostics', 'runtime-debug.jsonl')
    logs = existsSync(path) ? [path] : []
  } else if (simulator) {
    logs = diagnosticsLogsUnder(simulatorDataContainer(simulator, flag('--bundle') ?? 'app.poutine.mobile'))
  } else {
    usage('Name a vault or a simulator.')
  }

  const violations = []
  let unreadable = 0
  for (const log of logs) {
    for (const line of splitLines(readFileSync(log, 'utf8'))) {
      if (!line.includes('"invariant"')) continue
      let entry
      try {
        entry = JSON.parse(line)
      } catch (error) {
        unreadable += 1
        console.error(`[invariants] ${log}: a line is not JSON: ${error instanceof Error ? error.message : error}`)
        continue
      }
      if (entry.category !== 'invariant') continue
      if (since !== null && Date.parse(entry.at) < since) continue
      violations.push({ log, at: entry.at, invariant: entry.event, process: entry.details?.process, message: entry.details?.message, details: entry.details })
    }
  }

  if (asJson) {
    console.log(JSON.stringify({ logs, violations, unreadable }, null, 2))
  } else {
    console.log(`[invariants] ${logs.length} diagnostics log(s) read`)
    for (const violation of violations) console.log(`- ${violation.at} [${violation.process ?? 'renderer'}] ${violation.invariant}: ${violation.message}`)
    if (unreadable > 0) console.log(`[invariants] ${unreadable} unreadable line(s)`)
    console.log(violations.length === 0 ? '[invariants] no violations' : `[invariants] ${violations.length} violation(s)`)
  }
  process.exit(violations.length === 0 && unreadable === 0 ? 0 : 1)
} catch (error) {
  report(error)
}
