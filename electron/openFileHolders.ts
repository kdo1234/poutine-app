/**
 * One walk of every process, read with NO subprocess (SD4): the evidence the git lock sweep
 * (electron/gitIndexLockRecovery.ts) needs before it removes a lock file.
 *
 * - Which processes have each lock open: git keeps a lock open while it writes it (`git add` of
 *   large files, `gc`, `repack`).
 * - Which live git processes may be working in the repository: git closes a ref lock once it has
 *   written it and renames it only when the transaction commits (a `git update-ref --stdin`
 *   between `prepare` and `commit`), so a lock nobody has open may still belong to a live git.
 *   A git counts when its working directory is in the repository or in one of its linked
 *   worktrees (`.git/worktrees/<name>/gitdir`), a path on its command line or in its environment
 *   (`-C`, `--git-dir`, `--work-tree`, `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`) leads there by
 *   device and inode (so a symlinked spelling counts), a value there is the repository's path or a
 *   path under it, or this user can't read those (another user's git, e.g. one run as root). Shared cases:
 *   shared/contracts/git-lock-sweep/repo-git-cases.json (Swift: GitIndexLockRecovery).
 *
 * darwin walks every process through libproc (`proc_listallpids`, `proc_pidinfo(PROC_PIDLISTFDS)`,
 * `proc_pidfdinfo(PROC_PIDFDVNODEINFO)`, `proc_pidpath`, and for gits `PROC_PIDVNODEPATHINFO` and
 * `sysctl(KERN_PROCARGS2)`), fds only, about 10 ms for a thousand processes, on a worker thread
 * (`openFileScanWorker.ts`) so the main process never blocks on it. Not `proc_listpidspath`: it
 * also walks each process's mapped regions and silently skips a process when any of that walk
 * fails, which reads a live holder as "nobody". A process whose fds this user can't read is
 * skipped, as `lsof` skips it, and any other error makes the answer unknown. Linux reads
 * `/proc`. win32 asks Restart Manager and Toolhelp (electron/platform/win32/fileScan.ts).
 * Any other platform, or a darwin without koffi, answers null: unknown, never "nobody",
 * so the sweep keeps the lock unless it has other evidence.
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { resolvedPath } from './atomicWrite.ts'
import { darwinLibproc, pidAlive, processStartSeconds, type Libproc } from './processStartTime.ts'
import { hostPlatform } from './platform/host.ts'
import { win32ScanOpenFiles } from './platform/win32/fileScan.ts'

import type { GitProcessFacts, OpenFileScan, RepoGit, RepoIdentity, RepoRoot } from './openFileScanTypes.ts'
export type { GitProcessFacts, OpenFileScan, RepoGit, RepoIdentity }

/** git itself or one of its helpers (`git-remote-https`, `git-upload-pack`, …). */
function isGitExecutable(name: string) {
  return name === 'git' || name.startsWith('git-')
}

/** The deepest working directory the walk up from a git's cwd follows before it answers unknown. */
const maxDirectoryDepth = 256

/**
 * Whether the directory at `path` is one of the repository's roots or lies inside one, by device
 * and inode up the parents of the resolved path, so no spelling matters (`/private/var` for
 * `/var`, a symlinked folder, letter case, `/proc/<pid>/cwd`). Null when a step can't be read.
 * The parent is `dirname` of the resolved path: appending `/..` is the kernel's parent on Linux
 * and the link's own parent on Windows, which would step out of a cwd symlink.
 */
function insideByInode(path: string, repo: RepoIdentity): boolean | null {
  let current: string
  try {
    current = resolvedPath(path)
  } catch {
    // best-effort: a process entry that disappears mid-scan is skipped
    return null
  }
  let previous = ''
  for (let depth = 0; depth < maxDirectoryDepth; depth += 1) {
    let info
    try {
      info = statSync(current, { bigint: true })
    } catch {
      // best-effort: a process entry that disappears mid-scan is skipped
      return null
    }
    if (repo.roots.some((root) => info.dev === root.dev && info.ino === root.ino)) return true
    const key = `${info.dev}:${info.ino}`
    if (key === previous) return false // the filesystem root: its parent is itself
    previous = key
    const parent = dirname(current)
    if (parent === current) return false
    current = parent
  }
  return null
}

/** Options whose value is a path git works in; `-C` also moves where later relative paths start. */
const gitPathOptions = new Set(['-C', '--git-dir', '--work-tree'])
const gitPathAssignment = /^(?:--git-dir|--work-tree|GIT_DIR|GIT_WORK_TREE|GIT_COMMON_DIR)=(.+)$/su

/** The paths a git's arguments and environment tokens point it at, relative ones joined to its
 *  working directory as git does (after each `-C`). */
function gitPathArguments(tokens: string[], cwd: string): string[] {
  const paths: string[] = []
  let base = cwd
  const at = (value: string) => (isAbsolute(value) ? value : `${base}/${value}`)
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    if (gitPathOptions.has(token) && index + 1 < tokens.length) {
      const path = at(tokens[++index] ?? '')
      if (token === '-C') base = path
      paths.push(path)
      continue
    }
    const assigned = gitPathAssignment.exec(token)?.[1]
    if (assigned) paths.push(at(assigned))
  }
  return paths
}

/**
 * Whether a git process may be working in the repository: its working directory is in it (or
 * in a linked worktree of it), an argument or environment value is one of their paths or a path
 * under one, or a path its options give leads there. Anything this user can't read counts as yes.
 */
export function mayWorkInRepo(facts: GitProcessFacts, repo: RepoIdentity): boolean {
  const { cwd, commandLine } = facts
  if (cwd === null || commandLine === null) return true
  if (insideByInode(cwd, repo) !== false) return true
  const tokens = commandLine.toString('utf8').split('\0')
  // A token (or a NAME=value's value) that is a root's path or a path under it; never a mere
  // prefix, so `<vault>-2` is not the vault.
  const mentions = (token: string) => {
    const value = token.slice(token.indexOf('=') + 1)
    return repo.roots.some((root) => value === root.path || value.startsWith(`${root.path}/`))
  }
  return tokens.some(mentions) || gitPathArguments(tokens, cwd).some((path) => insideByInode(path, repo) === true)
}

function repoRoot(path: string): RepoRoot | null {
  const info = statSync(path, { bigint: true, throwIfNoEntry: false })
  return info ? { path, dev: info.dev, ino: info.ino } : null
}

/** `read()`, or null when it throws (a file or folder that isn't there). */
function readOrNull<T>(read: () => T): T | null {
  try {
    return read()
  } catch {
    // best-effort: a process file that cannot be read is skipped
    return null
  }
}

/**
 * The git the walk saw at `pid`, when it may be working in the repository (`mayWorkInRepo`),
 * except one whose facts could not be read because it exited during the walk (`alive` false):
 * a git that is gone works nowhere. Without that, any git on the Mac exiting mid-walk kept every
 * abandoned lock, and the next commit failed "cannot lock ref". The Swift sweep does the same
 * (GitIndexLockRecovery.macScan).
 */
export function repoGitOf(pid: number, facts: GitProcessFacts, startSeconds: number | null, alive: boolean, repo: RepoIdentity): RepoGit | null {
  if (!alive && (facts.cwd === null || facts.commandLine === null || startSeconds === null)) return null
  return mayWorkInRepo(facts, repo) ? { pid, startSeconds } : null
}

/** The repository at `repo` and its linked worktrees: each `.git/worktrees/<name>/gitdir` names
 *  the worktree's `.git` file. Null when the repository itself can't be read. Reads files and
 *  follows no link by hand: the symlink-probe concern stays with its owner. */
export function repoIdentity(repo: string): RepoIdentity | null {
  const main = repoRoot(repo)
  if (!main) return null
  const roots = [main]
  const worktrees = join(repo, '.git', 'worktrees')
  for (const name of readOrNull(() => readdirSync(worktrees)) ?? []) {
    const gitFile = readOrNull(() => readFileSync(join(worktrees, name, 'gitdir'), 'utf8').trim())
    // git writes the path absolute, or relative to this folder with worktree.useRelativePaths.
    const worktree = gitFile ? repoRoot(dirname(isAbsolute(gitFile) ? gitFile : join(worktrees, name, gitFile))) : null
    if (worktree) roots.push(worktree)
  }
  return { roots }
}

/** <sys/proc_info.h>: PROC_PIDLISTFDS, PROC_PIDVNODEPATHINFO, PROC_PIDFDVNODEINFO, PROX_FDTYPE_VNODE. */
const procPidListFds = 1
const procPidVnodePathInfo = 9
const procPidFdVnodeInfo = 1
const fdTypeVnode = 1
/** struct proc_fdinfo { int32 proc_fd; uint32 proc_fdtype }. */
const fdInfoBytes = 8
/** struct vnode_fdinfo: proc_fileinfo (24 bytes, fi_openflags first), then vnode_info whose
 *  vinfo_stat starts with uint32 vst_dev and has uint64 vst_ino at +8. */
const vnodeFdInfoBytes = 176
const vnodeDevOffset = 24
const vnodeInoOffset = 32
/** struct proc_vnodepathinfo: pvi_cdir then pvi_rdir, each a vnode_info (152 bytes) and a MAXPATHLEN (1024) path. */
const vnodePathInfoBytes = 2352
const cwdPathOffset = 152
const maxPathBytes = 1024
/** PROC_PIDPATHINFO_MAXSIZE, and ARG_MAX for one process's KERN_PROCARGS2 (argv and environment). */
const pidPathBytes = 4096
const procArgsBytes = 1 << 20
/** <sys/sysctl.h>: CTL_KERN, KERN_PROCARGS2. */
const ctlKern = 1
const kernProcArgs2 = 49
/** A watcher's O_EVTONLY open (a kqueue file watch) holds nothing. */
const openEventOnly = 0x8000
/** errno values: a process or fd that went away, or a process this user can't read. */
const errnoPerm = 1
const errnoNoEntry = 2
const errnoNoProcess = 3
const errnoIntr = 4
const errnoBadFd = 9
const errnoNoMem = 12
const errnoBusy = 16
const errnoAgain = 35
/** A transient proc_pidinfo/sysctl failure is retried this many times before the walk is unknown. */
const transientReadAttempts = 4

function transientErrno(errno: number) {
  return errno === errnoIntr || errno === errnoNoMem || errno === errnoBusy || errno === errnoAgain
}

/** Reads again while `retry` says the failure was transient, a few times, then returns the last read. */
function readPastTransient<T>(read: () => T, retry: (value: T) => boolean): T {
  let value = read()
  for (let attempt = 1; retry(value) && attempt < transientReadAttempts; attempt += 1) value = read()
  return value
}

type ListAllPids = (buffer: Int32Array, bytes: number) => number
type PidInfo = (pid: number, flavor: number, arg: bigint, buffer: Buffer, bytes: number) => number
type PidFdInfo = (pid: number, fd: number, flavor: number, buffer: Buffer, bytes: number) => number
type PidPath = (pid: number, buffer: Buffer, bytes: number) => number
type Sysctl = (name: Int32Array, nameLength: number, old: Buffer, oldLength: number[], newValue: null, newLength: number) => number
type FdWalk = { libproc: Libproc; listAllPids: ListAllPids; pidInfo: PidInfo; pidFdInfo: PidFdInfo; pidPath: PidPath; sysctl: Sysctl }
let fdWalk: FdWalk | null | undefined

function darwinFdWalk(): FdWalk | null {
  if (fdWalk !== undefined) return fdWalk
  fdWalk = null
  const libproc = darwinLibproc()
  if (!libproc) return fdWalk
  try {
    const { library } = libproc
    fdWalk = {
      libproc,
      listAllPids: library.func('int proc_listallpids(_Out_ int32_t *buffer, int buffersize)') as ListAllPids,
      pidInfo: library.func('int proc_pidinfo(int pid, int flavor, uint64_t arg, _Out_ uint8_t *buffer, int buffersize)') as PidInfo,
      pidFdInfo: library.func('int proc_pidfdinfo(int pid, int fd, int flavor, _Out_ uint8_t *buffer, int buffersize)') as PidFdInfo,
      pidPath: library.func('int proc_pidpath(int pid, _Out_ uint8_t *buffer, uint32_t buffersize)') as PidPath,
      sysctl: library.func('int sysctl(int32_t *name, uint32_t namelen, _Out_ uint8_t *oldp, _Inout_ size_t *oldlenp, void *newp, size_t newlen)') as Sysctl,
    }
  } catch {
    fdWalk = null
  }
  return fdWalk
}

function allPids(walk: FdWalk): Int32Array | null {
  for (let pids = new Int32Array(4096); ; pids = new Int32Array(pids.length * 2)) {
    const count = walk.listAllPids(pids, pids.byteLength)
    if (count < 0) return null
    if (count < pids.length) return pids.subarray(0, count)
  }
}

/** `pid`'s open fds as proc_fdinfo records; 'skip' for a process gone or not readable, null on any other error. */
function listFds(walk: FdWalk, pid: number): { bytes: number; records: Buffer } | 'skip' | null {
  for (let records = Buffer.alloc(fdInfoBytes * 256); ; records = Buffer.alloc(records.length * 2)) {
    const bytes = readPastTransient(
      () => walk.pidInfo(pid, procPidListFds, 0n, records, records.length),
      (wrote) => wrote < 0 && transientErrno(walk.libproc.errno()),
    )
    if (bytes <= 0) {
      const errno = walk.libproc.errno()
      return bytes === 0 || errno === errnoPerm || errno === errnoNoProcess ? 'skip' : null
    }
    if (bytes + fdInfoBytes < records.length) return { bytes, records }
  }
}

type Vnode = { dev: bigint; ino: bigint }
type DarwinBuffers = { vnode: Buffer; pathInfo: Buffer; pidPath: Buffer; procArgs: Buffer }

/** The indexes of `targets` that `pid` has open; 'skip' when it can't be read, null on any other error. */
function heldTargets(walk: FdWalk, pid: number, targets: (Vnode | null)[], vnode: Buffer): number[] | 'skip' | null {
  const fds = listFds(walk, pid)
  if (fds === 'skip' || fds === null) return fds
  const held = new Set<number>()
  for (let at = 0; at < fds.bytes; at += fdInfoBytes) {
    if (fds.records.readUInt32LE(at + 4) !== fdTypeVnode) continue
    const wrote = readPastTransient(
      () => walk.pidFdInfo(pid, fds.records.readInt32LE(at), procPidFdVnodeInfo, vnode, vnode.length),
      (size) => size !== vnode.length && transientErrno(walk.libproc.errno()),
    )
    if (wrote !== vnode.length) {
      const errno = walk.libproc.errno()
      if (errno === errnoBadFd || errno === errnoNoEntry || errno === errnoNoProcess) continue // closed meanwhile
      return errno === errnoPerm ? 'skip' : null
    }
    if ((vnode.readUInt32LE(0) & openEventOnly) !== 0) continue
    // dev_t is 32 bits; stat may widen it with its sign, so compare the low 32 bits.
    const dev = BigInt(vnode.readUInt32LE(vnodeDevOffset))
    const ino = vnode.readBigUInt64LE(vnodeInoOffset)
    targets.forEach((target, index) => {
      if (target !== null && dev === BigInt.asUintN(32, target.dev) && ino === target.ino) held.add(index)
    })
  }
  return [...held]
}

/** `pid`'s executable name; null for a process gone (or a zombie). */
function darwinExecutableName(walk: FdWalk, pid: number, buffer: Buffer): string | null {
  const length = walk.pidPath(pid, buffer, buffer.length)
  return length > 0 ? basename(buffer.toString('utf8', 0, length)) : null
}

/** What the darwin walk reads of one process, each read at the moment it is called. */
export type DarwinProcessReads = {
  executableName: () => string | null
  facts: () => GitProcessFacts
  startSeconds: () => number | null
  pidExists: () => boolean
}

/**
 * The git at `pid` the darwin walk counts, null for any other process. Whether it still runs is
 * read after its facts. A git partway through exit answers `kill(pid, 0)` until its parent reaps
 * it, while its facts and its path already fail, so it runs only when both still answer (as
 * GitIndexLockRecovery.isAlive decides).
 */
export function darwinRepoGitOf(pid: number, reads: DarwinProcessReads, repo: RepoIdentity): RepoGit | null {
  const name = reads.executableName()
  if (name === null || !isGitExecutable(name)) return null
  const facts = reads.facts()
  const startSeconds = reads.startSeconds()
  return repoGitOf(pid, facts, startSeconds, reads.pidExists() && reads.executableName() !== null, repo)
}

/** A git's working directory and its KERN_PROCARGS2 (argv and environment); null where unreadable. */
function darwinGitFacts(walk: FdWalk, pid: number, buffers: DarwinBuffers): GitProcessFacts {
  const { pathInfo, procArgs } = buffers
  const wrote = readPastTransient(
    () => walk.pidInfo(pid, procPidVnodePathInfo, 0n, pathInfo, pathInfo.length),
    (size) => size !== pathInfo.length && transientErrno(walk.libproc.errno()),
  )
  const end = pathInfo.indexOf(0, cwdPathOffset)
  const cwd = wrote === pathInfo.length ? pathInfo.toString('utf8', cwdPathOffset, end < 0 ? cwdPathOffset + maxPathBytes : Math.min(end, cwdPathOffset + maxPathBytes)) : null
  return { cwd, commandLine: darwinProcArgs(walk, pid, procArgs) }
}

/** `pid`'s KERN_PROCARGS2 (argv and environment); null where unreadable. */
function darwinProcArgs(walk: FdWalk, pid: number, procArgs: Buffer): Buffer | null {
  const length = [procArgs.length]
  const read = readPastTransient(
    () => {
      length[0] = procArgs.length
      return walk.sysctl(Int32Array.from([ctlKern, kernProcArgs2, pid]), 3, procArgs, length, null, 0)
    },
    (status) => status !== 0 && transientErrno(walk.libproc.errno()),
  )
  return read === 0 ? Buffer.from(procArgs.subarray(0, length[0])) : null
}

/**
 * The darwin walk, synchronous: run it on the scan thread (`scanOpenFiles` does), never on the
 * main process. A path that no longer exists has no holders.
 */
export function darwinScan(paths: string[], repo: string): OpenFileScan | null {
  const walk = darwinFdWalk()
  if (!walk) return null
  try {
    const targets = paths.map((path) => statSync(path, { bigint: true, throwIfNoEntry: false }) ?? null)
    const identity = repoIdentity(repo)
    const pids = allPids(walk)
    if (!pids || !identity) return null
    const buffers: DarwinBuffers = { vnode: Buffer.alloc(vnodeFdInfoBytes), pathInfo: Buffer.alloc(vnodePathInfoBytes), pidPath: Buffer.alloc(pidPathBytes), procArgs: Buffer.alloc(procArgsBytes) }
    const holders: Record<string, number[]> = Object.fromEntries(paths.map((path) => [path, []]))
    const repoGits: RepoGit[] = []
    for (const pid of pids) {
      if (pid <= 0) continue
      const held = heldTargets(walk, pid, targets, buffers.vnode)
      if (held === null) return null
      if (held !== 'skip') for (const index of held) holders[paths[index] ?? '']?.push(pid)
      const git = darwinRepoGitOf(pid, {
        executableName: () => darwinExecutableName(walk, pid, buffers.pidPath),
        facts: () => darwinGitFacts(walk, pid, buffers),
        startSeconds: () => processStartSeconds(pid),
        pidExists: () => pidAlive(pid),
      }, identity)
      if (git) repoGits.push(git)
    }
    return { holders, repoGits }
  } catch {
    // best-effort: a process scan that fails answers unknown
    return null
  }
}

/** How long the scan thread may take before its answer counts as unknown (the sweep then keeps every lock). */
const scanThreadTimeoutMs = 10_000

/** The scan thread's entry beside this module: the source when run from source (tests, the
 *  chaos children; Node strips its types), the built one beside main.js in the app. */
const scanWorkerEntry = join(dirname(fileURLToPath(import.meta.url)), import.meta.url.endsWith('.ts') ? 'openFileScanWorker.ts' : 'openFileScanWorker.js')

function darwinScanOffThread(paths: string[], repo: string): Promise<OpenFileScan | null> {
  return new Promise((resolve) => {
    let worker: Worker
    try {
      // Empty execArgv: a parent --input-type or --require is inherited by default and makes
      // this worker exit before it scans, which the sweep reads as "unknown" and keeps every lock.
      worker = new Worker(scanWorkerEntry, { execArgv: [], workerData: { paths, repo } })
    } catch {
      resolve(null)
      return
    }
    let settled = false
    let message: OpenFileScan | null | undefined
    const finish = (scan: OpenFileScan | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(scan)
    }
    // Exit and the timeout must not beat a message queued in the same turn.
    const finishUnlessMessage = () => {
      setImmediate(() => finish(message === undefined ? null : message))
    }
    const timer = setTimeout(() => {
      void worker.terminate()
      finishUnlessMessage()
    }, scanThreadTimeoutMs)
    worker.once('message', (scan: OpenFileScan | null) => {
      message = scan
      finish(scan)
    })
    worker.once('error', () => finishUnlessMessage())
    worker.once('exit', () => {
      if (message !== undefined) finish(message)
      else finishUnlessMessage()
    })
  })
}

/** A `/proc/<pid>/stat` line's command name and state (`Z` for a zombie). */
function procStat(line: string | null): { name: string; state: string } | null {
  const open = line?.indexOf('(') ?? -1
  const close = line?.lastIndexOf(')') ?? -1
  if (line === null || open < 0 || close < open) return null
  return { name: line.slice(open + 1, close), state: line.slice(close + 2, close + 3) }
}

/** Whether a `/proc/<pid>/stat` state is a process still running, not a zombie or a dead one. */
function procRunning(parsed: { state: string }) {
  return parsed.state !== 'Z' && parsed.state !== 'X'
}

/** A live Linux git's facts: `<procDir>/cwd` resolves to its working directory (another
 *  user's can't be read, so the walk up from it answers unknown). */
async function procGitFacts(procDir: string): Promise<GitProcessFacts> {
  // best-effort: a process file that cannot be read is skipped
  const [argv = null, environment = null] = await Promise.all(['cmdline', 'environ'].map((name) => readFile(join(procDir, name)).catch(() => null)))
  return { cwd: join(procDir, 'cwd'), commandLine: argv === null || environment === null ? null : Buffer.concat([argv, environment]) }
}

/**
 * The same scan from a Linux-style `procRoot` (`/proc`): each `<procRoot>/<pid>/fd/<n>`
 * resolves to an open file, compared by device and inode (as libproc compares vnodes), so no
 * path spelling matters; a git's `stat`, `cwd`, `cmdline` and `environ` give its facts.
 * Processes whose fds this user can't read are skipped, as `lsof` skips them. Null when
 * `procRoot` or the repository can't be read. `startOf` reads a pid's start (the kernel's, by default).
 */
export async function procScan(paths: string[], repo: string, procRoot = '/proc', startOf: (pid: number) => number | null = processStartSeconds): Promise<OpenFileScan | null> {
  let entries: string[]
  try {
    entries = await readdir(procRoot)
  } catch {
    // best-effort: a process list that cannot be read answers unknown
    return null
  }
  // best-effort: a path that cannot be stated is not held
  const targets = await Promise.all(paths.map((path) => stat(path).catch(() => null)))
  const identity = repoIdentity(repo)
  if (!identity) return null
  const opensOf = async (fdPath: string) => {
    // best-effort: a path that cannot be stated is not held
    const open = await stat(fdPath).catch(() => null)
    return paths.filter((_, index) => open !== null && open.dev === targets[index]?.dev && open.ino === targets[index]?.ino)
  }
  const scanned = await Promise.all(entries.filter((name) => /^\d+$/u.test(name)).map(async (pid) => {
    const procDir = join(procRoot, pid)
    // best-effort: a process whose file descriptors cannot be listed holds nothing
    const fds = await readdir(join(procDir, 'fd')).catch(() => [] as string[])
    const held = new Set((await Promise.all(fds.map((fd) => opensOf(join(procDir, 'fd', fd))))).flat())
    // best-effort: a process stat that cannot be read is skipped
    const readStat = async () => procStat(await readFile(join(procDir, 'stat'), 'utf8').catch(() => null))
    const parsed = await readStat()
    const liveGit = parsed !== null && isGitExecutable(parsed.name) && procRunning(parsed)
    const facts = liveGit ? await procGitFacts(procDir) : null
    let repoGit: ReturnType<typeof repoGitOf> = null
    if (facts) {
      const startSeconds = startOf(Number(pid))
      // Read again after the facts: a git that exited since is a zombie until reaped, and its cwd
      // link no longer resolves, which would read as another user's.
      const after = await readStat()
      if (after !== null && procRunning(after)) repoGit = repoGitOf(Number(pid), facts, startSeconds, true, identity)
    }
    return { pid: Number(pid), held, repoGit }
  }))
  const holders: Record<string, number[]> = Object.fromEntries(paths.map((path) => [path, scanned.filter((entry) => entry.held.has(path)).map((entry) => entry.pid)]))
  const repoGits = scanned.flatMap((entry) => (entry.repoGit ? [entry.repoGit] : []))
  return { holders, repoGits }
}

/**
 * Who has each of `paths` open, and which live gits may be working in the repository at
 * `repo`, from one walk of every process; null when this platform can't tell. Never spawns a
 * process: darwin walks on a worker thread, Linux reads `/proc` asynchronously, and Windows
 * asks Restart Manager and Toolhelp.
 */
export function scanOpenFiles(paths: string[], repo: string): Promise<OpenFileScan | null> {
  if (hostPlatform() === 'darwin') return darwinScanOffThread(paths, repo)
  if (hostPlatform() === 'linux') return procScan(paths, repo)
  if (hostPlatform() === 'win32') return Promise.resolve(win32ScanOpenFiles(paths, repo, repoIdentity, repoGitOf))
  return Promise.resolve(null)
}

/** The environment variable a sandbox run's processes carry: `POUTINE_RUN_MARK=<run id>`. Every
 *  process the run starts inherits it, so a descendant reparented out of the run's process
 *  tree is still found at the kill deadline (electron/sandboxBroker.ts). */
export const runMarkerEnvKey = 'POUTINE_RUN_MARK'

/** True when `commandLine` (a process's argv and environment, NUL separated) holds the entry
 *  `POUTINE_RUN_MARK=<runId>` exactly. A process without it, or with another run's id or a
 *  longer id sharing the prefix, is not the run's. */
export function carriesRunMarker(commandLine: Buffer, runId: string): boolean {
  const entry = `${runMarkerEnvKey}=${runId}`
  return runId !== '' && commandLine.toString('latin1').split('\0').includes(entry)
}

/** The pids among `processes` that carry the run's marker, never `exceptPid`. */
export function markedPids(processes: readonly { pid: number; commandLine: Buffer | null }[], runId: string, exceptPid: number): number[] {
  return processes.filter((entry) => entry.pid !== exceptPid && entry.commandLine !== null && carriesRunMarker(entry.commandLine, runId)).map((entry) => entry.pid)
}

/**
 * The live processes of this user that carry run `runId`'s marker, from one synchronous walk:
 * darwin reads each process's KERN_PROCARGS2, Linux its `<procRoot>/<pid>/environ`. Other
 * platforms, and a walk that cannot start, answer an empty list (the group walk and the pid
 * marks still apply). Never signals; the caller does. macOS hides the
 * environment of a SIP-protected program (/bin/sleep, /bin/sh): such a process is not found.
 */
export function processesCarryingRunMarker(runId: string, options: { procRoot?: string; platform?: string; ownPid?: number } = {}): number[] {
  const platform = options.platform ?? hostPlatform()
  const ownPid = options.ownPid ?? process.pid
  if (platform === 'darwin') {
    const walk = darwinFdWalk()
    const pids = walk ? allPids(walk) : null
    if (!walk || !pids) return []
    const procArgs = Buffer.alloc(procArgsBytes)
    return markedPids([...pids].filter((pid) => pid > 0).map((pid) => ({ pid, commandLine: darwinProcArgs(walk, pid, procArgs) })), runId, ownPid)
  }
  if (platform === 'linux') {
    const procRoot = options.procRoot ?? '/proc'
    const names = readOrNull(() => readdirSync(procRoot)) ?? []
    return markedPids(names.filter((name) => /^\d+$/u.test(name)).map((name) => ({ pid: Number(name), commandLine: readOrNull(() => readFileSync(join(procRoot, name, 'environ'))) })), runId, ownPid)
  }
  return []
}
