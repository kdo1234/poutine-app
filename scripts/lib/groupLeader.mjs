#!/usr/bin/env node
// node scripts/lib/groupLeader.mjs <command> [args...]
//
// The leader of a gate step's process group (scripts/gate.mjs run() starts every step it may stop
// this way). It starts the command in its own group and passes its exit on. Its stdin is a pipe
// from the gate: when that closes because the gate (or the test that started it) died without
// stopping the step, the leader kills its whole group, so a step never outlives the gate that
// started it. A hang fixture's vitest once spun for 51 minutes after its test process was gone.
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { hostPlatform } from '../../electron/platform/host.ts'
import { killProcessGroup, onInterrupt, signalProcessGroup } from './runWithTimeout.mjs'

/** npm is npm.cmd on Windows. spawn cannot run a .cmd without a shell. */
export function commandNeedsWindowsShell(command, platform = hostPlatform()) {
  return platform === 'win32' && /\.(?:cmd|bat)$/iu.test(command)
}

// The leader is the only process that hears its stdin close. A kill of the leader alone
// (not its group) used to leave the group running. The watchdog (scripts/dev/groupWatchdog.mjs)
// is in its own group: when the leader disappears it ends the leader's group, then exits.
const groupWatchdog = fileURLToPath(new URL('../dev/groupWatchdog.mjs', import.meta.url))

function watchLeaderGroup(leaderPid) {
  const watchdog = spawn(process.execPath, [groupWatchdog, String(leaderPid)], { detached: true, stdio: 'ignore' })
  watchdog.unref()
  watchdog.on('error', () => {})
}

const entry = process.argv[1]
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const [command, ...args] = process.argv.slice(2)
  if (!command) {
    console.error('groupLeader: usage: groupLeader.mjs <command> [args...]')
    process.exit(64)
  }

  // A stop goes to the whole group: the command handles it, and the leader waits for its exit.
  watchLeaderGroup(process.pid)
  const stopIgnoring = onInterrupt(() => {})
  const child = spawn(command, args, {
    stdio: ['ignore', 'inherit', 'inherit'],
    shell: commandNeedsWindowsShell(command),
  })
  const orphaned = () => killProcessGroup(process.pid)
  process.stdin.on('end', orphaned)
  process.stdin.on('error', orphaned)
  process.stdin.resume()

  child.on('error', (error) => {
    console.error(`groupLeader: ${command}: ${error.message}`)
    process.exit(127)
  })
  child.on('exit', (code, signal) => {
    if (!signal) process.exit(code ?? 1)
    // Ended by a signal: the leader (and anything left in its group) ends by the same one.
    stopIgnoring()
    signalProcessGroup(process.pid, signal)
  })
}
