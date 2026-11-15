#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// Hang watchdog: finds the things that make test runs stall or leak, one line per finding.
//
//   npm run hang:watchdog                        one scan (samples CPU for 3 s)
//   npm run hang:watchdog -- --stalled-minutes 5 idle threshold (default 10)
//   npm run hang:watchdog -- --watch 30          rescan every 30 s; "idle" = no CPU used
//                                                since the process was first seen
//   npm run hang:watchdog -- --json              findings as JSON
//
// Findings:
//   STALLED    a test/build process (xcodebuild, xctest, simctl, playwright, vitest, swift test,
//              or an Electron app from this repo's worktrees) older than N minutes that used
//              no CPU over the sample window (in --watch mode: for N minutes);
//   ORPHAN     a test app (Electron with --use-mock-keychain / a temp profile) whose parent
//              is gone — it will run until someone kills it;
//   SIMULATOR  a booted iOS simulator.
// Exit status 1 when anything is found, else 0. It only reports; it never kills anything.
import { execFileSync } from 'node:child_process'
import { xcrunBin } from './lib/systemBins.mjs'
import { gitBin } from './lib/gitBin.mjs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { commandsByPid, commandsForPids, processStatTable } from './lib/processListing.mjs'

const scriptRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// The pid that spawned this process, read before any scan. Watch mode stops once that pid is gone.
// Reading it later would see launchd after a reparent and the scan would not end.
const startedByPid = process.ppid

/** ps elapsed time ([[dd-]hh:]mm:ss) or cpu time ([[dd-]hh:]mm:ss.ss) in seconds. */
export function parseDuration(value) {
  const [days, rest] = value.includes('-') ? value.split('-') : ['0', value]
  return Number(days) * 86_400 + rest.split(':').map(Number).reduce((total, part) => total * 60 + part, 0)
}

/** Rows of a pid/ppid/etime/%cpu/time listing. The last column (argv, or the executable path) is optional. */
export function parsePs(output) {
  return splitLines(output).map((line) => line.trim()).filter(Boolean).map((line) => {
    const match = line.match(/^(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(\S+)(?:\s+(\S.*|))?$/u)
    if (!match) return null
    return {
      pid: Number(match[1]),
      ppid: Number(match[2]),
      ageSeconds: parseDuration(match[3]),
      cpuPercent: Number(match[4]),
      cpuSeconds: parseDuration(match[5]),
      command: match[6] ?? '',
    }
  }).filter(Boolean)
}

/**
 * Attach per-pid command lines onto a stat listing. The stat listing has no command column,
 * so one process's argv cannot make the whole table overflow.
 */
export function processesFromListings(statListing, commandListing) {
  const commands = commandsByPid(commandListing)
  return parsePs(statListing).map((row) => ({ ...row, command: commands.get(row.pid) ?? row.command }))
}

const electronMain = /\/Electron\.app\/Contents\/MacOS\/Electron(?:\s|$)/u
const testAppMarkers = [/--use-mock-keychain/u, /\/poutine-(?:e2e|perf|dev-temp)-[^/\s]*\//u, /--user-data-dir=\S*\/(?:T|tmp)\//u]

/** Which test/build tool a command is, or null. `repoRoot` scopes Electron to this repo's worktrees. */
export function testProcessKind(command, repoRoot) {
  const executable = command.split(/\s+/u)[0] ?? ''
  const name = executable.slice(executable.lastIndexOf('/') + 1)
  if (name === 'xcodebuild') return 'xcodebuild'
  if (name === 'xctest' || /\/XCTRunner(?:\s|$)|-Runner\.app\/|\/xctest(?:\s|$)/u.test(command)) return 'xctest'
  if (name === 'simctl' || /\bxcrun simctl\b/u.test(command)) return 'simctl'
  if (name === 'swift-test' || /\bswift(?:-build)? test\b|\bswift-test\b/u.test(command)) return 'swift-test'
  if (/\bplaywright(?:\.js|\.mjs)?\b.*\btest\b|\/@playwright\/test\//u.test(command)) return 'playwright'
  if (/\bvitest(?:\.mjs)?\b/u.test(command)) return 'vitest'
  if (electronMain.test(command) && command.includes(`${repoRoot}/`)) return 'electron'
  return null
}

export function isTestApp(row) {
  return electronMain.test(row.command) && testAppMarkers.some((marker) => marker.test(row.command))
}

/**
 * The findings for a process snapshot. Idleness comes from `idleSeconds(pid)` (watch mode:
 * how long its CPU time has not moved) when given; otherwise a test process is stalled when
 * it is older than N minutes and `cpuUsed(pid)` — CPU seconds over the sample window, or null
 * when unknown (then ps %CPU decides) — is ~0.
 */
export function detectHangs({ processes, cpuUsed = () => null, idleSeconds = null, simulators = [], stalledMinutes = 10, repoRoot = scriptRepoRoot, selfPids = [process.pid, process.ppid] }) {
  const findings = []
  const alive = new Set(processes.map((row) => row.pid))
  const ignored = new Set(selfPids)
  for (const row of processes) {
    if (ignored.has(row.pid)) continue
    if (isTestApp(row) && (row.ppid === 1 || !alive.has(row.ppid))) {
      findings.push({ kind: 'ORPHAN', pid: row.pid, ageSeconds: row.ageSeconds, cpuPercent: row.cpuPercent, command: row.command })
      continue
    }
    const tool = testProcessKind(row.command, repoRoot)
    if (!tool || row.ageSeconds < stalledMinutes * 60) continue
    let idle
    if (idleSeconds) {
      idle = idleSeconds(row.pid) >= stalledMinutes * 60
    } else {
      const used = cpuUsed(row.pid)
      idle = used === null ? row.cpuPercent < 0.5 : used < 0.05 && row.cpuPercent < 1
    }
    if (idle) findings.push({ kind: 'STALLED', tool, pid: row.pid, ageSeconds: row.ageSeconds, cpuPercent: row.cpuPercent, command: row.command })
  }
  for (const simulator of simulators) {
    findings.push({ kind: 'SIMULATOR', udid: simulator.udid, name: simulator.name, runtime: simulator.runtime, ageSeconds: simulator.ageSeconds ?? null })
  }
  return findings
}

export function formatAge(seconds) {
  if (seconds === null || seconds === undefined) return '?'
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`
  const hours = Math.floor(seconds / 3600)
  return `${hours}h${String(Math.round((seconds % 3600) / 60)).padStart(2, '0')}m`
}

export function formatFinding(finding) {
  if (finding.kind === 'SIMULATOR') {
    return `SIMULATOR udid=${finding.udid} name="${finding.name}" runtime=${finding.runtime ?? '?'} booted-for=${formatAge(finding.ageSeconds)}`
  }
  const tool = finding.tool ? ` tool=${finding.tool}` : ''
  return `${finding.kind}${tool} pid=${finding.pid} age=${formatAge(finding.ageSeconds)} cpu=${finding.cpuPercent.toFixed(1)}% cmd=${finding.command.slice(0, 200)}`
}

/** Booted simulators from `xcrun simctl list devices booted --json`, aged by their launchd_sim. */
export function bootedSimulators(simctlJson, processes) {
  return Object.entries(simctlJson.devices ?? {}).flatMap(([runtime, devices]) => devices
    .filter((device) => device.state === 'Booted')
    .map((device) => ({
      udid: device.udid,
      name: device.name,
      runtime: runtime.replace('com.apple.CoreSimulator.SimRuntime.', ''),
      ageSeconds: processes.find((row) => row.command.includes('launchd_sim') && row.command.includes(device.udid))?.ageSeconds ?? null,
    })))
}

// Executables whose argv the detectors read: the test/build tools, node (vitest, playwright),
// Electron, and launchd_sim (simulator age).
const candidateExecutables = /^(?:xcodebuild|xctest|xcrun|simctl|swift|swift-test|swift-build|node|Electron|launchd_sim|XCTRunner|[^/]*-Runner)$/u

/** True when `command=` is worth reading for this row, judged from its executable path. */
export function needsCommandLine(row) {
  const executable = row.command
  return candidateExecutables.test(executable.slice(executable.lastIndexOf('/') + 1))
}

/**
 * Stat columns and executable paths for every process, then `command=` only for the candidate
 * executables. Never a whole-system command listing.
 */
function snapshot() {
  const stats = processStatTable()
  return processesFromListings(stats, commandsForPids(parsePs(stats).filter(needsCommandLine).map((row) => row.pid)))
}

function simulatorList(processes) {
  try {
    const output = execFileSync(xcrunBin, ['simctl', 'list', 'devices', 'booted', '--json'], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] })
    return bootedSimulators(JSON.parse(output), processes)
  } catch {
    // best-effort: a simulator list that fails leaves no booted devices
    return []
  }
}

function mainRepoRoot() {
  try {
    const common = execFileSync(gitBin, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: scriptRepoRoot, encoding: 'utf8' }).trim()
    return dirname(common)
  } catch {
    // best-effort: a git common dir that cannot be read stays the script repo
    return scriptRepoRoot
  }
}

// EPERM means the pid exists and this process cannot signal it. Only a real absence ends the wait.
export function processStillRunning(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function parseArgs(argv) {
  const value = (flag, fallback) => {
    const index = argv.indexOf(flag)
    return index >= 0 ? Number(argv[index + 1]) : fallback
  }
  return {
    stalledMinutes: value('--stalled-minutes', 10),
    sampleSeconds: value('--sample', 3),
    watchSeconds: argv.includes('--watch') ? value('--watch', 30) : 0,
    json: argv.includes('--json'),
  }
}

function report(findings, json) {
  if (json) console.log(JSON.stringify(findings, null, 2))
  else if (findings.length === 0) console.log('hang-watchdog: nothing stalled, no orphaned test apps, no booted simulators.')
  else for (const finding of findings) console.log(formatFinding(finding))
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const repoRoot = mainRepoRoot()
  if (!options.watchSeconds) {
    const first = snapshot()
    await new Promise((resolveDelay) => setTimeout(resolveDelay, options.sampleSeconds * 1000))
    const second = snapshot()
    const before = new Map(first.map((row) => [row.pid, row.cpuSeconds]))
    const findings = detectHangs({
      processes: second,
      cpuUsed: (pid) => (before.has(pid) ? second.find((row) => row.pid === pid).cpuSeconds - before.get(pid) : null),
      simulators: simulatorList(second),
      stalledMinutes: options.stalledMinutes,
      repoRoot,
    })
    report(findings, options.json)
    process.exitCode = findings.length > 0 ? 1 : 0
    return
  }
  // Watch mode: a process counts as idle once its CPU time has not moved for N minutes.
  // The scan ends when the parent that started this process is gone. A signal still stops it at once.
  const lastActive = new Map()
  const reported = new Set()
  while (processStillRunning(startedByPid)) {
    const rows = snapshot()
    const now = Date.now()
    for (const row of rows) {
      const previous = lastActive.get(row.pid)
      if (!previous || row.cpuSeconds - previous.cpuSeconds >= 0.05) lastActive.set(row.pid, { cpuSeconds: row.cpuSeconds, at: now })
    }
    const findings = detectHangs({
      processes: rows,
      idleSeconds: (pid) => (now - (lastActive.get(pid)?.at ?? now)) / 1000,
      simulators: simulatorList(rows),
      stalledMinutes: options.stalledMinutes,
      repoRoot,
    })
    for (const finding of findings) {
      const key = `${finding.kind}:${finding.pid ?? finding.udid}`
      if (reported.has(key)) continue
      reported.add(key)
      report([finding], options.json)
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, options.watchSeconds * 1000))
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(2)
  })
}
