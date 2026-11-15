/**
 * The one owner of "when did process <pid> start" (WN6): the kernel's start time in unix
 * seconds, read with NO subprocess. darwin asks proc_pidinfo(PROC_PIDTBSDINFO) through koffi;
 * Linux reads /proc. win32 (and any other platform) returns null by contract: a platform
 * that can identify a pid treats an unknown start as "the owner may be alive" (READ-2).
 * win32 cannot, so those locks use the heartbeat instead of the pid (WN11).
 * Never `ps`: a stalled or slow `ps` must not hang a lock waiter or app startup (TQ1, FL1).
 *
 * Users: the repo write lock (electron/repoWriteLock.ts), the vault instance lock
 * (electron/vaultInstanceLock.ts) and the soak's writer (scripts/lib/soak/vaultWriter.mjs).
 * It also owns loading darwin's libproc (`darwinLibproc`), which the git lock sweep's holder
 * probe (electron/openFileHolders.ts) shares.
 * Scripts import this module by its `.ts` path and Node strips the types. Its one
 * relative import uses a `.ts` extension (`./platform/host.ts`).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { hostPlatform } from './platform/host.ts'

/** sizeof(struct proc_bsdinfo) and the offset of pbi_start_tvsec (PROC_PIDTBSDINFO). */
const procPidTbsdinfo = 3
const procBsdInfoBytes = 136
const procStartSecondsOffset = 120
/** Linux exports starttime in USER_HZ, which the ABI fixes at 100. */
const linuxUserHz = 100

type ProcPidinfo = (pid: number, flavor: number, arg: bigint, buffer: Buffer, size: number) => number
/** A koffi-loaded library: `func` binds one C function by its signature. */
type KoffiLibrary = { func: (signature: string) => unknown }
/** libproc plus koffi's `errno()`, the errno the last call on this thread set. */
export type Libproc = { library: KoffiLibrary; errno: () => number }
type KoffiModule = { load: (file: string) => KoffiLibrary; errno: () => number }
let libproc: Libproc | null | undefined
let procPidinfo: ProcPidinfo | null = null
let procPidinfoLoaded = false
/** Unix seconds before which a struct read is not a start time (September 2001). */
const earliestStartSeconds = 1_000_000_000
/** Unix seconds after which a struct read is not a start time (2100-01-01). A wrong offset must not look like a start. */
const latestStartSeconds = 4_102_444_800

function inStartRange(seconds: number) {
  return seconds > earliestStartSeconds && seconds < latestStartSeconds
}

/**
 * True when `seconds` can be a process start. The upper bound is this process's own
 * kernel start plus its uptime, so a wrong struct offset cannot look like a different
 * process and let a waiter reclaim a live lock. No `Date.now`: the kernel clock is the source.
 */
function plausibleStartSeconds(seconds: number) {
  if (!inStartRange(seconds)) return false
  const own = ownRawStart()
  if (own === null || !inStartRange(own)) return false
  return seconds <= own + Math.ceil(process.uptime()) + 2
}

/**
 * darwin's libproc through koffi, loaded once; null on any other platform or when koffi or
 * the library can't load. The one loader of libproc: electron/openFileHolders.ts binds its
 * open-file calls from it too.
 */
export function darwinLibproc(): Libproc | null {
  if (libproc !== undefined) return libproc
  libproc = null
  if (hostPlatform() !== 'darwin') return libproc
  try {
    const koffi = createRequire(import.meta.url)('koffi') as KoffiModule
    libproc = { library: koffi.load('/usr/lib/libproc.dylib'), errno: () => koffi.errno() }
  } catch {
    libproc = null
  }
  return libproc
}

/** `proc_pidinfo(PROC_PIDTBSDINFO)` via koffi, loaded on the first darwin read. No subprocess. */
function darwinProcPidinfo(): ProcPidinfo | null {
  if (procPidinfoLoaded) return procPidinfo
  procPidinfoLoaded = true
  try {
    procPidinfo = (darwinLibproc()?.library.func('int proc_pidinfo(int pid, int flavor, uint64_t arg, _Out_ uint8_t *buffer, int buffersize)') ?? null) as ProcPidinfo | null
  } catch {
    procPidinfo = null
  }
  return procPidinfo
}

function rawDarwinStart(pid: number): number | null {
  const proc = darwinProcPidinfo()
  if (!proc) return null
  try {
    const buffer = Buffer.alloc(procBsdInfoBytes)
    const wrote = proc(pid, procPidTbsdinfo, 0n, buffer, buffer.length)
    if (wrote < procStartSecondsOffset + 8) return null
    return Number(buffer.readBigUInt64LE(procStartSecondsOffset))
  } catch {
    // best-effort: a process start time that cannot be read is unknown
    return null
  }
}

/** `/proc/<pid>/stat` field 22 plus `/proc/stat` `btime`. No subprocess. */
function rawLinuxStart(pid: number): number | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const commEnd = stat.lastIndexOf(')')
    if (commEnd < 0) return null
    const fields = stat.slice(commEnd + 2).trim().split(' ')
    const ticks = Number(fields[19])
    if (!Number.isInteger(ticks) || ticks < 0) return null
    const btime = Number(readFileSync('/proc/stat', 'utf8').match(/^btime (\d+)$/m)?.[1])
    if (!Number.isInteger(btime)) return null
    return btime + Math.floor(ticks / linuxUserHz)
  } catch {
    // best-effort: a process start time that cannot be read is unknown
    return null
  }
}


/** Darwin and Linux identify a pid by its kernel start. win32 does not (WN11). */
export function processStartIdentifiesPid(): boolean {
  const platform = hostPlatform()
  return platform === 'darwin' || platform === 'linux'
}

/** The kernel start before the plausible-range check. One platform read for every caller. */
function rawProcessStartSeconds(pid: number): number | null {
  const platform = hostPlatform()
  if (platform === 'win32' || !Number.isInteger(pid) || pid <= 0) return null
  if (platform === 'darwin') return rawDarwinStart(pid)
  if (platform === 'linux') return rawLinuxStart(pid)
  return null
}

let ownRaw: number | null | undefined
function ownRawStart(): number | null {
  if (ownRaw !== undefined) return ownRaw
  ownRaw = rawProcessStartSeconds(process.pid)
  return ownRaw
}

/**
 * The kernel's start time of `pid` in unix seconds, or null when it can't be read.
 * win32 returns null by contract. Never spawns: a stalled `ps` must not fail or spin a waiter.
 * The owner file records this same value, so the writer and the checker share one clock.
 */
export function processStartSeconds(pid: number): number | null {
  const seconds = rawProcessStartSeconds(pid)
  return seconds !== null && plausibleStartSeconds(seconds) ? seconds : null
}

/** This process's kernel start: what a lock owner file records for this process. */
export function ownProcessStartSeconds() {
  return processStartSeconds(process.pid)
}

/** Whether process `pid` still exists (EPERM: it does, as another user's). */
export function pidAlive(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { code?: unknown }).code === 'EPERM'
  }
}

/** struct proc_bsdinfo: pbi_ppid at 16, pbi_pgid at 100 (pbi_start_tvsec stays at 120). */
const procPpidOffset = 16
const procPgidOffset = 100

export type KernelProcessRow = { pid: number; ppid: number; pgid: number }

type ListAllPids = (buffer: Int32Array, bytes: number) => number
let listAllPids: ListAllPids | null | undefined

function darwinListAllPids(): ListAllPids | null {
  if (listAllPids !== undefined) return listAllPids
  listAllPids = null
  const libproc = darwinLibproc()
  if (!libproc) return listAllPids
  try {
    listAllPids = libproc.library.func('int proc_listallpids(_Out_ int32_t *buffer, int buffersize)') as ListAllPids
  } catch {
    listAllPids = null
  }
  return listAllPids
}

/** Darwin libproc or Linux /proc. Null where a pid cannot be listed without a subprocess (win32). */
export function kernelProcessTable(): KernelProcessRow[] | null {
  const platform = hostPlatform()
  if (platform === 'darwin') return darwinProcessTable()
  if (platform === 'linux') return linuxProcessTable()
  return null
}

function darwinProcessTable(): KernelProcessRow[] | null {
  const list = darwinListAllPids()
  const info = darwinProcPidinfo()
  if (!list || !info) return null
  let pids = new Int32Array(4096)
  let count = -1
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      count = list(pids, pids.byteLength)
    } catch {
      // best-effort: libproc failing to list pids leaves no kernel table
      return null
    }
    if (count < 0) return null
    if (count < pids.length) break
    pids = new Int32Array(pids.length * 2)
    count = -1
  }
  if (count < 0) return null
  const rows: KernelProcessRow[] = []
  const buffer = Buffer.alloc(procBsdInfoBytes)
  for (let index = 0; index < count; index += 1) {
    const pid = pids[index] ?? 0
    if (pid <= 0) continue
    try {
      const wrote = info(pid, procPidTbsdinfo, 0n, buffer, buffer.length)
      if (wrote < procPgidOffset + 4) continue
      rows.push({ pid, ppid: buffer.readUInt32LE(procPpidOffset), pgid: buffer.readUInt32LE(procPgidOffset) })
    } catch {
      // best-effort: a pid that exited during the walk is not in the table
    }
  }
  return rows.length > 0 ? rows : null
}

function linuxProcessTable(): KernelProcessRow[] | null {
  let names: string[]
  try {
    names = readdirSync('/proc')
  } catch {
    // best-effort: a host without /proc has no kernel table
    return null
  }
  const rows: KernelProcessRow[] = []
  for (const name of names) {
    if (!/^\d+$/u.test(name)) continue
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8')
      const commEnd = stat.lastIndexOf(')')
      if (commEnd < 0) continue
      const fields = stat.slice(commEnd + 2).trim().split(' ')
      const ppid = Number(fields[1])
      const pgid = Number(fields[2])
      if (!Number.isInteger(ppid) || !Number.isInteger(pgid)) continue
      rows.push({ pid: Number(name), ppid, pgid })
    } catch {
      // best-effort: a pid that exited between the listing and the read is not in the table
    }
  }
  return rows.length > 0 ? rows : null
}
