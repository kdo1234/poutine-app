/**
 * PV4: agent scratch a crash left behind. A run removes its own scratch on the
 * normal path (the Claude Code scratch HOME, which holds that run's
 * transcripts; the sandboxed agent's and the Learn kernel's scratch). A
 * crash skips that, so main sweeps once at startup (next to
 * sweepTranscriptionAudio). Codex and Copilot runs have no scratch: they run
 * as the user's own CLIs.
 *
 * Each of these directories names the process that made it
 * (`agentScratchPrefix`), so the sweep removes only the
 * ones older than an hour whose process is gone: a long run of another
 * Poutine instance keeps its directory. A directory whose name holds no pid
 * belongs to no live run.
 */
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { removeTreeSync } from './atomicWrite'
import { pidAlive } from './processStartTime'
import { nowMs } from '../src/domain/dateKeys'

export const claudeScratchPrefix = 'poutine-claude-'
export const sandboxAgentScratchPrefix = 'poutine-agent-'
export const learnKernelScratchPrefix = 'poutine-learn-kernel-'
const tempScratchPrefixes = [claudeScratchPrefix, sandboxAgentScratchPrefix, learnKernelScratchPrefix]

export const agentScratchMaxAgeMs = 60 * 60 * 1000

/** The mkdtemp prefix of a scratch directory: it names the creating process. */
export function agentScratchPrefix(prefix: string, pid = process.pid): string {
  return `${prefix}${pid}-`
}

const pidAfterPrefix = /^(\d+)-/u

function ownerPid(rest: string): number | null {
  const match = pidAfterPrefix.exec(rest)
  return match ? Number(match[1]) : null
}

function removeIfStale(path: string, pid: number | null, now: number, alive: (pid: number) => boolean): void {
  try {
    const info = statSync(path)
    if (!info.isDirectory() || now - info.mtimeMs <= agentScratchMaxAgeMs) return
    if (pid !== null && alive(pid)) return
    removeTreeSync(path)
  } catch {
    // best-effort: a directory that vanished or cannot be read is skipped; the next start tries again.
  }
}

function entries(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    // best-effort: a scratch directory that cannot be listed has nothing to sweep
    return []
  }
}

/** Removes this app's agent scratch in `tempDir` that a crash left. */
export function sweepAgentScratch(input: { tempDir: string; now?: number; alive?: (pid: number) => boolean }): void {
  const now = input.now ?? nowMs()
  const alive = input.alive ?? pidAlive
  for (const name of entries(input.tempDir)) {
    const prefix = tempScratchPrefixes.find((candidate) => name.startsWith(candidate))
    if (prefix) removeIfStale(join(input.tempDir, name), ownerPid(name.slice(prefix.length)), now, alive)
  }
}
