/**
 * Ends one process and every process it started (`taskkill /T /F`).
 * `killNow` and the gate's process-group stop both call this on Windows.
 * A signal from another process is TerminateProcess and does not reach a group.
 * taskkill /T misses a child whose parent has already exited. Toolhelp still
 * names that child with the dead parent id (64-bit PROCESSENTRY32W), so those
 * are terminated too.
 */
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { hostPlatform } from './platform/host.ts'
import { withTelemetryOff } from './telemetryOffEnv.ts'

const processEntryBytes = 568
const processIdOffset = 8
const parentOffset = 32
const terminateAccess = 0x0001

type KoffiLibrary = { func: (signature: string) => unknown }
type KoffiModule = { load: (file: string) => KoffiLibrary }
type Snapshot = (flags: number, pid: number) => unknown
type Walk = (snapshot: unknown, entry: Buffer) => number
type CloseHandle = (handle: unknown) => number
type OpenProcess = (access: number, inherit: number, pid: number) => unknown
type Terminate = (handle: unknown, code: number) => number

type Kernel = {
  snapshot: Snapshot
  first: Walk
  next: Walk
  close: CloseHandle
  open: OpenProcess
  terminate: Terminate
}

let kernel: Kernel | null | undefined

function loadKernel(): Kernel | null {
  if (kernel !== undefined) return kernel
  kernel = null
  try {
    const koffi = createRequire(import.meta.url)('koffi') as KoffiModule
    const library = koffi.load('kernel32.dll')
    kernel = {
      snapshot: library.func('void * __stdcall CreateToolhelp32Snapshot(uint32_t flags, uint32_t pid)') as Snapshot,
      first: library.func('int __stdcall Process32FirstW(void *snapshot, _Inout_ uint8_t *entry)') as Walk,
      next: library.func('int __stdcall Process32NextW(void *snapshot, _Inout_ uint8_t *entry)') as Walk,
      close: library.func('int __stdcall CloseHandle(void *handle)') as CloseHandle,
      open: library.func('void * __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)') as OpenProcess,
      terminate: library.func('int __stdcall TerminateProcess(void *handle, uint32_t code)') as Terminate,
    }
  } catch {
    kernel = null
  }
  return kernel
}

/** Descendants of `root`, children before parents. The root itself is not included. */
function descendantPids(root: number, bound: Kernel): number[] {
  const shot = bound.snapshot(0x2, 0)
  if (!shot) return []
  const entry = Buffer.alloc(processEntryBytes + 64)
  entry.writeUInt32LE(processEntryBytes, 0)
  const children = new Map<number, number[]>()
  try {
    let more = bound.first(shot, entry)
    while (more) {
      const pid = entry.readUInt32LE(processIdOffset)
      const parent = entry.readUInt32LE(parentOffset)
      const list = children.get(parent)
      if (list) list.push(pid)
      else children.set(parent, [pid])
      entry.writeUInt32LE(processEntryBytes, 0)
      more = bound.next(shot, entry)
    }
  } finally {
    bound.close(shot)
  }
  const ordered: number[] = []
  const seen = new Set<number>([root])
  const stack = [...(children.get(root) ?? [])]
  while (stack.length > 0) {
    const pid = stack.pop()
    if (pid === undefined || pid <= 0 || seen.has(pid)) continue
    seen.add(pid)
    ordered.push(pid)
    for (const child of children.get(pid) ?? []) stack.push(child)
  }
  return ordered.reverse()
}

function terminatePid(bound: Kernel, pid: number): void {
  if (pid <= 0 || pid === process.pid) return
  const handle = bound.open(terminateAccess, 0, pid)
  if (!handle) return
  try {
    bound.terminate(handle, 1)
  } finally {
    bound.close(handle)
  }
}

/** Pids `root` started, not including `root`. The tree kill walks the same snapshot. */
export function win32DescendantPids(root: number): number[] {
  if (!Number.isInteger(root) || root <= 0 || hostPlatform() !== 'win32') return []
  const bound = loadKernel()
  if (!bound) return []
  try {
    return descendantPids(root, bound)
  } catch {
    // best-effort: a snapshot that cannot be read names no descendants
    return []
  }
}

export function taskkillTree(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) return
  const killer = spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', env: withTelemetryOff(process.env) })
  killer.unref()
  if (hostPlatform() !== 'win32') return
  const bound = loadKernel()
  if (!bound) return
  try {
    for (const child of descendantPids(pid, bound)) terminatePid(bound, child)
  } catch {
    // best-effort: taskkill remains the tree kill when the snapshot cannot be read
  }
}
