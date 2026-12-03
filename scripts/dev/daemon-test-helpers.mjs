import { splitLines } from '../lib/splitLines.mjs'
// Test helpers for the daemon tools (tsrefs, swiftrefs): run one, and find the PIDs of the daemon it left on a test socket dir.
import { spawnSync } from 'node:child_process'
import { lsofBin } from '../lib/systemBins.mjs'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/** A scratch socket dir plus `stopDaemons()` for afterAll: it SIGTERMs by PID every daemon listening there and removes the dir. */
export function socketSandbox(prefix) {
  const sockDir = mkdtempSync(join(tmpdir(), prefix))
  const stopDaemons = () => {
    let names = []
    try { names = readdirSync(sockDir) } catch {
      // best-effort: a socket dir that is already gone has no daemon to stop
      names = []
    }
    const pids = new Set()
    for (const name of names) {
      if (!name.endsWith('.pid')) continue
      const pid = Number(readFileSync(join(sockDir, name), 'utf8').trim())
      if (pid) pids.add(pid)
    }
    const socks = names.filter((n) => n.endsWith('.sock')).map((n) => join(sockDir, n))
    for (const sock of socks) {
      const listed = spawnSync(lsofBin, ['-t', sock], { encoding: 'utf8' })
      for (const pid of splitLines(listed.stdout ?? '').filter(Boolean).map(Number)) pids.add(pid)
    }
    for (const pid of pids) {
      try { process.kill(pid, 'SIGKILL') } catch {
        // best-effort: a process that has already exited is already stopped
      }
    }
    // Windows keeps the daemon's node.exe locked until the process has actually exited.
    if (pids.size > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
    rmSync(sockDir, { recursive: true, force: true })
  }
  return { sockDir, stopDaemons }
}

/** Runs `node <script> ...args` in `cwd` with the env, returning spawnSync's result. */
export const runNode = (script, args, cwd, env = {}, timeout = 2 * 60 * 1000) =>
  spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env }, timeout })

/** The repo root, and a runner for one tool script in this folder: `tool('swiftrefs').run(args, env)` runs it from the repo root. */
export const repoRoot = resolve(import.meta.dirname, '../..')
export const tool = (name) => ({
  script: resolve(import.meta.dirname, `${name}.mjs`),
  run: (args, env, timeout) => runNode(resolve(import.meta.dirname, `${name}.mjs`), args, repoRoot, env, timeout),
})
