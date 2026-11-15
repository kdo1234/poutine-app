import { appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseManagedElectronChildren } from './dev-server-manager.mjs'
import { listDirectChildCommands } from './lib/processListing.mjs'
import { stopProcess } from './lib/runWithTimeout.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const logPath = join(root, '.codex', 'run', 'app.log')
const parentPid = Number(process.argv[2])
const intervalMs = Number(process.env.POUTINE_DEV_PRUNER_INTERVAL_MS ?? 1000)
const terminateAfterMs = Number(process.env.POUTINE_DEV_PRUNER_KILL_AFTER_MS ?? 2500)

function log(message) {
  const line = `[${new Date().toISOString()}] dev-electron-pruner: ${message}\n`
  try {
    appendFileSync(logPath, line)
  } catch {
    // best-effort: logging must never keep the watchdog alive or crash it.
  }
}

function isPidAlive(pid) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function managedElectronChildren() {
  try {
    return parseManagedElectronChildren(listDirectChildCommands(parentPid), parentPid)
  } catch (error) {
    log(`unable to inspect process tree: ${error?.message ?? String(error)}`)
    return []
  }
}

function terminate(pid) {
  void stopProcess(pid, { graceMs: terminateAfterMs })
}

function pruneOnce() {
  if (!isPidAlive(parentPid)) {
    log(`parent pid ${parentPid} exited; stopping watchdog`)
    process.exit(0)
  }
  const children = managedElectronChildren()
  if (children.length <= 1) return
  const stale = children.slice(0, -1)
  log(`pruning stale Electron app pids ${stale.map((child) => child.pid).join(', ')}; keeping ${children.at(-1)?.pid}`)
  for (const child of stale) terminate(child.pid)
}

if (!Number.isInteger(parentPid) || parentPid <= 0) {
  log(`invalid parent pid ${process.argv[2] ?? '<missing>'}`)
  process.exit(1)
}

log(`watching managed parent pid ${parentPid}`)
pruneOnce()
setInterval(pruneOnce, intervalMs)
