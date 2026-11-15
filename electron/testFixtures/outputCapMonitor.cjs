#!/usr/bin/env node
/**
 * Stub Seatbelt monitor for the output-cap tests. Records SIGTERM, leaves a
 * grandchild in its own session, and SIGKILLs that session when SIGTERM arrives.
 * It does not exit on SIGTERM: the parent SIGKILLs this process only after the
 * grandchild is gone. A parent SIGKILL cannot run this handler, so the
 * grandchild would stay alive.
 *
 * POUTINE_ORPHAN_STDOUT=1 (the abort deadline test): the grandchild shares this
 * process's stdout, nothing is written, and the terminate signal is only recorded, so this
 * process ignores it and, once killed, never closes: the grandchild holds the pipe.
 * POUTINE_GROUP_GRANDCHILD_PID names a file for a second grandchild that stays in this
 * process's own group (the first one is in a session of its own, as the confined program is).
 */
const { spawn } = require('node:child_process')
const { resolve } = require('node:path')
const { pathToFileURL } = require('node:url')

const recordPath = process.env.POUTINE_SIGNAL_RECORD
const pidPath = process.env.POUTINE_GRANDCHILD_PID
const monitorPidPath = process.env.POUTINE_MONITOR_PID
const orphanStdout = process.env.POUTINE_ORPHAN_STDOUT === '1'
if (!recordPath || !pidPath) {
  process.stderr.write('output cap monitor missing POUTINE_SIGNAL_RECORD or POUTINE_GRANDCHILD_PID\n')
  process.exit(1)
}

void (async () => {
  const owner = await import(pathToFileURL(resolve(__dirname, '../atomicWrite.ts')).href)
  /** Writes `pid` to `path` (the test reads it). */
  const recordPid = (path, pid) => {
    owner.writeFileAtomicSync(path, `${pid}\n`, { createParents: false })
  }
  // The handler is on before any pid file. The test aborts as soon as it can read those
  // pids; the default action would orphan the session.
  let signaled = false
  let grandchild
  process.on('SIGTERM', () => {
    signaled = true
    owner.appendBytesSync(recordPath, 'SIGTERM\n')
    if (orphanStdout) return
    if (typeof grandchild?.pid === 'number' && grandchild.pid > 0) {
      try { process.kill(-grandchild.pid, 'SIGKILL') } catch {
        // best-effort: killing a process that has already gone
      }
      try { process.kill(grandchild.pid, 'SIGKILL') } catch {
        // best-effort: killing a process that has already gone
      }
    }
  })
  /** A grandchild that idles until it is killed; its pid goes to `path`. */
  function startSleeper(path, options) {
    const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], options)
    sleeper.on('exit', () => {})
    recordPid(path, sleeper.pid)
    return sleeper
  }
  if (monitorPidPath) recordPid(monitorPidPath, process.pid)

  process.stdin.resume()

  grandchild = startSleeper(pidPath, {
    detached: true,
    stdio: orphanStdout ? ['ignore', 'inherit', 'ignore'] : 'ignore',
  })
  const groupPidPath = process.env.POUTINE_GROUP_GRANDCHILD_PID
  if (groupPidPath) startSleeper(groupPidPath, { stdio: 'ignore' })

// Holds the process open after the grandchild dies so the parent can observe
// the empty tree and only then SIGKILL this monitor.
const keepAlive = setInterval(() => {}, 1000)
void keepAlive

const chunk = Buffer.alloc(64 * 1024, 0x78)
function flood() {
  if (signaled || orphanStdout) return
  if (!process.stdout.write(chunk)) {
    process.stdout.once('drain', flood)
    return
  }
  setImmediate(flood)
}
flood()
})().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
  process.exit(1)
})
