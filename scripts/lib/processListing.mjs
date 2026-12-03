// Process listings that never ask `ps` for every process's command line.
// A pid/ppid (and stat) table is bounded. `command=` is read with `-p` for the pids we already chose.
import { execFileSync } from 'node:child_process'
import { hostPlatform } from '../../electron/platform/host.ts'
import { win32CommandLine } from '../../electron/platform/win32/fileScan.ts'
import { win32DescendantPids } from '../../electron/taskkillTree.ts'
import { psBin } from './systemBins.mjs'

const commandBatchSize = 32

function lines(text) {
  return text.split(/\r?\n/u)
}

function ps(args) {
  // Git for Windows ships a ps that rejects the BSD flags these listings use (`-axo`, `-g`).
  // A Windows stall still gets the Node report; `sample` is macOS-only (PORT-1).
  if (hostPlatform() === 'win32') return ''
  return execFileSync(psBin, args, { encoding: 'utf8' })
}

/** pid → command from `ps -o pid=,command= -p …` output. */
export function commandsByPid(commandListing) {
  const commands = new Map()
  for (const line of lines(commandListing)) {
    const match = /^\s*(\d+)\s+(\S.*|)$/u.exec(line)
    if (match) commands.set(Number(match[1]), match[2])
  }
  return commands
}

/** The pids in process group `pgid` (a pid/pgid table, no command lines). */
export function processGroupPids(pgid) {
  if (!pgid) return []
  const pids = []
  for (const line of lines(ps(['-axo', 'pid=,pgid=']))) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/u.exec(line)
    if (match && Number(match[2]) === pgid) pids.push(Number(match[1]))
  }
  return pids
}

/** `command=` for `pids`, in small batches, so one long argv cannot overflow the whole query. */
export function commandsForPids(pids) {
  if (hostPlatform() === 'win32') {
    return pids.flatMap((pid) => {
      const command = win32CommandLine(Number(pid))
      return command ? [`${pid} ${command}`] : []
    }).join('\n')
  }
  const chunks = []
  for (let index = 0; index < pids.length; index += commandBatchSize) {
    const batch = pids.slice(index, index + commandBatchSize)
    try {
      chunks.push(ps(['-o', 'pid=,command=', '-p', batch.join(',')]))
    } catch {
      // A pid can exit before this query (ps then exits 1), or one argv can overflow the batch:
      // ask for each pid alone so the others in the batch are not lost.
      for (const pid of batch) {
        try {
          chunks.push(ps(['-o', 'pid=,command=', '-p', String(pid)]))
        } catch {
          // best-effort: gone, or its argv alone exceeds the buffer.
        }
      }
    }
  }
  return chunks.join('\n')
}

/**
 * Command lines of the direct children of `parentPid`. The stat table has no command column;
 * commands are fetched only for those children.
 */
export function childCommandListing(pidPpidListing, commandListing, parentPid) {
  if (!parentPid) return ''
  const commands = commandsByPid(commandListing)
  const out = []
  for (const line of lines(pidPpidListing)) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/u.exec(line)
    if (!match || Number(match[2]) !== parentPid) continue
    const pid = Number(match[1])
    out.push(`${pid} ${parentPid} ${commands.get(pid) ?? ''}`)
  }
  return out.join('\n')
}

export function listDirectChildCommands(parentPid) {
  if (!parentPid) return ''
  const stats = ps(['-axo', 'pid=,ppid='])
  const childPids = []
  for (const line of lines(stats)) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/u.exec(line)
    if (match && Number(match[2]) === parentPid) childPids.push(match[1])
  }
  if (childPids.length === 0) return ''
  return childCommandListing(stats, commandsForPids(childPids), parentPid)
}

/**
 * pid, ppid, elapsed, %cpu, cpu time and executable path (`comm=`, bounded by PATH_MAX) for every
 * process. No argv column.
 */
export function processStatTable() {
  return ps(['-axo', 'pid=,ppid=,etime=,%cpu=,time=,comm='])
}

/** `rootPid`'s descendants from a `pid= ppid= pgid=` table: their pids and the distinct process groups they sit in. */
export function descendantsWithGroups(rootPid, listing) {
  const children = new Map()
  const groupOf = new Map()
  for (const line of lines(listing)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)/u.exec(line)
    if (!match) continue
    const [pid, parent, group] = [Number(match[1]), Number(match[2]), Number(match[3])]
    const siblings = children.get(parent) ?? []
    siblings.push(pid)
    children.set(parent, siblings)
    groupOf.set(pid, group)
  }
  const pids = []
  const queue = [...(children.get(rootPid) ?? [])]
  while (queue.length) {
    const pid = queue.shift()
    if (pids.includes(pid)) continue
    pids.push(pid)
    queue.push(...(children.get(pid) ?? []))
  }
  return { pids, groups: [...new Set(pids.map((pid) => groupOf.get(pid)))] }
}

/** The live descendants of `rootPid` and their process groups (swift test puts xctest workers in groups of their own). */
export function listDescendantsWithGroups(rootPid) {
  // Windows has no process groups. The tree kill stops these pids through taskkill /T on the root.
  if (hostPlatform() === 'win32') return { pids: win32DescendantPids(rootPid), groups: [] }
  return descendantsWithGroups(rootPid, ps(['-axo', 'pid=,ppid=,pgid=']))
}
