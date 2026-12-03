/**
 * The memory and process-count limits of a sandboxed run on Linux (the Mac helper enforces its own).
 * bubblewrap sets none, and an rlimit counts one process (memory) or the whole user (processes), so
 * the app reads the run's own tree from /proc: every process of the sandbox is a descendant of the
 * launched bubblewrap. CPU time and file size are rlimits (linux/agentLaunch.ts).
 */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { logElectronError } from '../../logger'
import type { SandboxRunWatch } from '../../sandboxBroker'

const pollMs = 100
/** bubblewrap's own process inside the pid namespace; it is not one of the run's. */
const bubblewrapOwnProcesses = 1

export type RunUsage = { processes: number; residentKb: number }

/** The processes below `root` and what they hold in memory (resident and swapped), from `procRoot`. */
async function runTreeUsage(root: number, procRoot = '/proc'): Promise<RunUsage> {
  const names = (await readdir(procRoot)).filter((name) => /^\d+$/u.test(name))
  // best-effort: a process that exits while /proc is read is not part of the run any more
  const read = (pid: string, file: string) => readFile(join(procRoot, pid, file), 'utf8').catch(() => '')
  const children = new Map<number, number[]>()
  await Promise.all(names.map(async (name) => {
    const stat = await read(name, 'stat')
    // The command name is in parentheses and may hold spaces: the parent pid is the 2nd field after it.
    const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])
    if (!stat || !Number.isInteger(parent)) return
    const siblings = children.get(parent)
    if (siblings) siblings.push(Number(name))
    else children.set(parent, [Number(name)])
  }))
  const tree: number[] = []
  const waiting = [...(children.get(root) ?? [])]
  for (let pid = waiting.pop(); pid !== undefined; pid = waiting.pop()) {
    tree.push(pid)
    waiting.push(...(children.get(pid) ?? []))
  }
  const sizes = await Promise.all(tree.map(async (pid) => {
    const status = await read(String(pid), 'status')
    return [...status.matchAll(/^(?:VmRSS|VmSwap):\s+(\d+)/gmu)].reduce((sum, match) => sum + Number(match[1]), 0)
  }))
  return { processes: tree.length, residentKb: sizes.reduce((sum, size) => sum + size, 0) }
}

/** Why a run is over its limits, with the Mac helper's exit codes; undefined while it is within them. */
export function runLimitExceeded(usage: RunUsage, limits: { memoryMb: number; maxProcesses: number }): { code: number; message: string } | undefined {
  if (usage.residentKb > limits.memoryMb * 1024) return { code: 121, message: 'The agent exceeded the memory limit.' }
  if (usage.processes > limits.maxProcesses + bubblewrapOwnProcesses) return { code: 121, message: 'The agent started more processes than its limit allows.' }
  return undefined
}

export function linuxRunWatch(limits: { memoryMb: number; maxProcesses: number }, procRoot = '/proc'): SandboxRunWatch {
  return (pid, exceeded) => {
    let reading = false
    const end = (over: { code: number; message: string }) => {
      clearInterval(timer)
      exceeded(over)
    }
    const poll = async () => {
      reading = true
      try {
        const over = runLimitExceeded(await runTreeUsage(pid, procRoot), limits)
        if (over) end(over)
      } catch (error) {
        // A limit that cannot be checked is not a limit: the run ends.
        logElectronError('sandbox.run_limits_unreadable', error)
        end({ code: 125, message: 'The sandbox could not check the run’s limits, so the run was stopped.' })
      } finally {
        reading = false
      }
    }
    const timer = setInterval(() => {
      if (!reading) void poll()
    }, pollMs)
    timer.unref()
    return () => clearInterval(timer)
  }
}
