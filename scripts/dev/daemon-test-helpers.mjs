import { splitLines } from '../lib/splitLines.mjs'
// Test helpers for the daemon tools (tsrefs, swiftrefs): run one, and find the PIDs of the daemon it left on a test socket dir.
import { spawnSync } from 'node:child_process'
import { lsofBin } from '../lib/systemBins.mjs'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/** A scratch socket dir plus `stopDaemons()` for afterAll: it SIGTERMs by PID every daemon listening there and removes the dir. */
export function socketSandbox(prefix) {
  const sockDir = mkdtempSync(join(tmpdir(), prefix))
  const stopDaemons = () => {
    const socks = readdirSync(sockDir).filter((n) => n.endsWith('.sock')).map((n) => join(sockDir, n))
    for (const sock of socks) {
      for (const pid of splitLines(spawnSync(lsofBin, ['-t', sock], { encoding: 'utf8' }).stdout).filter(Boolean).map(Number)) {
        try { process.kill(pid, 'SIGTERM') } catch {
          // best-effort: a process that has already exited is already stopped
        }
      }
    }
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
