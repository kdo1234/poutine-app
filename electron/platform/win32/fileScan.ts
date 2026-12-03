/**
 * Who has each path open, and which live git processes may be working in a repository,
 * read with no subprocess (SD4). Restart Manager names the processes that have a path
 * open. Toolhelp names each git; its working directory, command line and environment say
 * whether it may be working in the repository. Any call that fails answers null: unknown,
 * never "nobody", so the sweep keeps the lock.
 *
 * The process walk stays with `scanOpenFiles` (electron/openFileHolders.ts). This file is
 * only the Windows reads that walk calls.
 */
import { createRequire } from 'node:module'
import { pidAlive } from '../../processStartTime.ts'
import type { GitProcessFacts, OpenFileScan, RepoGit, RepoIdentity } from '../../openFileScanTypes.ts'

/** RM_PROCESS_INFO: pid and FILETIME (12), two WCHAR names (512 + 128), four ULONG fields (16). */
const rmProcessInfoBytes = 668
/** RmGetList has more entries than the buffer. */
const errorMoreData = 234
/** The path is already gone, so nobody has it open. */
const errorNotFound = new Set([2, 3])
/** ProcessCommandLineInformation. The command line follows the UNICODE_STRING at this offset. */
const processCommandLine = 60
const commandLineHeaderBytes = 16
/** RTL_USER_PROCESS_PARAMETERS: CurrentDirectory.DosPath, then Environment. */
const currentDirectoryOffset = 0x38
const environmentOffset = 0x80
/** FILETIME 100-ns ticks between 1601-01-01 and 1970-01-01. */
const windowsEpochTicks = 116444736000000000n
const ticksPerSecond = 10000000n
/** One page of an environment block, and how many pages a readable block may span. */
const environmentPageBytes = 4096
const maxEnvironmentPages = 64
/** PROCESSENTRY32W: pid at 8, szExeFile at 44, and the size Toolhelp expects in dwSize. */
const processEntryBytes = 568
const processIdOffset = 8
const exeNameOffset = 44
const exeNameChars = 260
const queryAccess = 0x0400 | 0x0010 | 0x1000

type KoffiLibrary = { func: (signature: string) => unknown }
type KoffiModule = { load: (file: string) => KoffiLibrary }
type StartSession = (session: number[], flags: number, key: Buffer) => number
type RegisterResources = (session: number, files: number, names: string[], apps: number, appList: null, services: number, serviceList: null) => number
type GetList = (session: number, needed: number[], count: number[], info: Buffer | null, reason: number[]) => number
type EndSession = (session: number) => number
type OpenProcess = (access: number, inherit: number, pid: number) => unknown
type CloseHandle = (handle: unknown) => number
type ReadMemory = (processHandle: unknown, address: bigint, buffer: Buffer, size: bigint, read: bigint[]) => number
type QueryProcess = (processHandle: unknown, klass: number, buffer: Buffer, length: number, returned: number[]) => number
type ProcessTimes = (processHandle: unknown, creation: Buffer, exit: Buffer, kernel: Buffer, user: Buffer) => number
type Snapshot = (flags: number, pid: number) => unknown
type WalkEntry = (snapshot: unknown, entry: Buffer) => number

type ScanBindings = {
  holdersOf(path: string): number[] | null
  eachProcess(visit: (pid: number, exe: string) => void): boolean
  factsOf(pid: number): { cwd: string | null; commandLine: Buffer | null; startSeconds: number | null } | null
  commandOf(pid: number): string | null
}

let bindings: ScanBindings | null | undefined

/**
 * Split a Windows command line the way CommandLineToArgvW does, so a path in quotes stays one
 * token and a following `-C` or `--git-dir` is the next one.
 */
function windowsCommandTokens(command: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quoted = false
  let index = 0
  while (index < command.length && (command[index] === ' ' || command[index] === '\t')) index += 1
  while (index < command.length) {
    let slashes = 0
    while (command[index] === '\\') {
      slashes += 1
      index += 1
    }
    if (command[index] === '"') {
      current += '\\'.repeat(Math.floor(slashes / 2))
      if (slashes % 2 === 1) current += '"'
      else quoted = !quoted
      index += 1
      continue
    }
    if (slashes > 0) current += '\\'.repeat(slashes)
    if (index >= command.length) break
    const char = command[index] ?? ''
    if (!quoted && (char === ' ' || char === '\t')) {
      tokens.push(current)
      current = ''
      while (command[index] === ' ' || command[index] === '\t') index += 1
      continue
    }
    current += char
    index += 1
  }
  if (current.length > 0) tokens.push(current)
  return tokens
}

/** A directory path without the trailing slash the process block stores, leaving `C:\` alone. */
function trimDirectorySlash(path: string): string {
  let end = path.length
  while (end > 3 && (path[end - 1] === '\\' || path[end - 1] === '/')) end -= 1
  return end === path.length ? path : path.slice(0, end)
}

function isGitExe(name: string): boolean {
  const stem = name.toLowerCase().endsWith('.exe') ? name.slice(0, -4) : name
  const folded = stem.toLowerCase()
  return folded === 'git' || folded.startsWith('git-')
}

function exeName(entry: Buffer): string {
  const raw = entry.subarray(exeNameOffset, exeNameOffset + exeNameChars * 2).toString('utf16le')
  const end = raw.indexOf('\0')
  return end === -1 ? raw : raw.slice(0, end)
}

function fileTimeSeconds(creation: Buffer): number | null {
  const ticks = (BigInt(creation.readUInt32LE(4)) << 32n) + BigInt(creation.readUInt32LE(0))
  if (ticks === 0n) return null
  const unix = Number((ticks - windowsEpochTicks) / ticksPerSecond)
  return Number.isFinite(unix) && unix > 0 ? unix : null
}

/** The UTF-16 block at `address`, up to the double NUL that ends an environment. Null when a page cannot be read. */
function readBlock(readAt: (address: bigint, size: number) => Buffer | null, address: bigint, byteLength: number): Buffer | null {
  const buffer = Buffer.alloc(byteLength)
  const page = readAt(address, byteLength)
  if (!page || page.length < byteLength) return null
  page.copy(buffer)
  return buffer
}

function readEnvironment(readAt: (address: bigint, size: number) => Buffer | null, address: bigint): string | null {
  const pages: Buffer[] = []
  for (let page = 0; page < maxEnvironmentPages; page += 1) {
    const chunk = readAt(address + BigInt(page * environmentPageBytes), environmentPageBytes)
    if (!chunk) return null
    pages.push(chunk)
    const all = Buffer.concat(pages)
    for (let offset = 0; offset + 3 < all.length; offset += 2) {
      if (all.readUInt16LE(offset) === 0 && all.readUInt16LE(offset + 2) === 0) return all.subarray(0, offset).toString('utf16le')
    }
  }
  return null
}

function commandBuffer(command: string, environment: string): Buffer {
  const entries = environment === '' ? windowsCommandTokens(command) : [...windowsCommandTokens(command), ...environment.split('\0').filter((entry) => entry !== '')]
  return Buffer.from(entries.join('\0'), 'utf8')
}

/** ProcessCommandLineInformation: the UTF-16 command follows the header, or null when the process cannot be read. */
function commandText(queryProcess: QueryProcess, handle: unknown): string | null {
  const commandBytes = Buffer.alloc(environmentPageBytes * 8)
  const returned = [0]
  if (queryProcess(handle, processCommandLine, commandBytes, commandBytes.length, returned) !== 0) return null
  const bytes = commandBytes.readUInt16LE(0)
  if (bytes === 0) return ''
  if (bytes > commandBytes.length - commandLineHeaderBytes) return null
  return commandBytes.subarray(commandLineHeaderBytes, commandLineHeaderBytes + bytes).toString('utf16le').replace(/\0+$/u, '')
}

function loadBindings(): ScanBindings | null {
  if (bindings !== undefined) return bindings
  bindings = null
  try {
    const koffi = createRequire(import.meta.url)('koffi') as KoffiModule
    const restart = koffi.load('Rstrtmgr.dll')
    const kernel = koffi.load('kernel32.dll')
    const ntdll = koffi.load('ntdll.dll')
    const start = restart.func('uint32_t __stdcall RmStartSession(_Out_ uint32_t *session, uint32_t flags, _Out_ uint16_t *key)') as StartSession
    const register = restart.func('uint32_t __stdcall RmRegisterResources(uint32_t session, uint32_t nFiles, str16 *files, uint32_t nApps, void *apps, uint32_t nServices, void *services)') as RegisterResources
    const getList = restart.func('uint32_t __stdcall RmGetList(uint32_t session, _Inout_ uint32_t *needed, _Inout_ uint32_t *count, _Out_ void *info, _Out_ uint32_t *reason)') as GetList
    const end = restart.func('uint32_t __stdcall RmEndSession(uint32_t session)') as EndSession
    const openProcess = kernel.func('void * __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)') as OpenProcess
    const closeHandle = kernel.func('int __stdcall CloseHandle(void *handle)') as CloseHandle
    const readMemory = kernel.func('int __stdcall ReadProcessMemory(void *process, uintptr_t address, _Out_ uint8_t *buffer, uintptr_t size, _Out_ uintptr_t *read)') as ReadMemory
    const queryProcess = ntdll.func('int32_t __stdcall NtQueryInformationProcess(void *process, uint32_t klass, _Out_ uint8_t *buffer, uint32_t length, _Out_ uint32_t *returned)') as QueryProcess
    const processTimes = kernel.func('int __stdcall GetProcessTimes(void *process, _Out_ uint8_t *creation, _Out_ uint8_t *exit, _Out_ uint8_t *kernel, _Out_ uint8_t *user)') as ProcessTimes
    const snapshot = kernel.func('void * __stdcall CreateToolhelp32Snapshot(uint32_t flags, uint32_t pid)') as Snapshot
    const firstProcess = kernel.func('int __stdcall Process32FirstW(void *snapshot, _Inout_ uint8_t *entry)') as WalkEntry
    const nextProcess = kernel.func('int __stdcall Process32NextW(void *snapshot, _Inout_ uint8_t *entry)') as WalkEntry
    const basicInfo = 0
    bindings = {
      holdersOf(path) {
        const session = [0]
        const key = Buffer.alloc(66)
        if (start(session, 0, key) !== 0) return null
        try {
          const registered = register(session[0] ?? 0, 1, [path], 0, null, 0, null)
          // A file that is already gone has nobody holding it. Any other failure is unknown.
          if (registered !== 0) return errorNotFound.has(registered) ? [] : null
          const needed = [0]
          const count = [0]
          const reason = [0]
          let code = getList(session[0] ?? 0, needed, count, null, reason)
          if (code === 0 && (needed[0] ?? 0) === 0) return []
          if (code !== 0 && code !== errorMoreData) return null
          const info = Buffer.alloc((needed[0] ?? 0) * rmProcessInfoBytes)
          count[0] = needed[0] ?? 0
          code = getList(session[0] ?? 0, needed, count, info, reason)
          if (code !== 0) return null
          const pids: number[] = []
          for (let index = 0; index < (count[0] ?? 0); index += 1) {
            const pid = info.readUInt32LE(index * rmProcessInfoBytes)
            if (pid > 0 && !pids.includes(pid)) pids.push(pid)
          }
          return pids
        } finally {
          end(session[0] ?? 0)
        }
      },
      eachProcess(visit) {
        const shot = snapshot(0x2, 0)
        if (!shot) return false
        const entry = Buffer.alloc(processEntryBytes + 64)
        entry.writeUInt32LE(processEntryBytes, 0)
        try {
          let more = firstProcess(shot, entry)
          if (!more) return false
          while (more) {
            visit(entry.readUInt32LE(processIdOffset), exeName(entry))
            entry.writeUInt32LE(processEntryBytes, 0)
            more = nextProcess(shot, entry)
          }
          return true
        } finally {
          closeHandle(shot)
        }
      },
      factsOf(pid) {
        const handle = openProcess(queryAccess, 0, pid)
        if (!handle) return null
        try {
          const readAt = (address: bigint, size: number) => {
            const buffer = Buffer.alloc(size)
            const read = [0n]
            return readMemory(handle, address, buffer, BigInt(size), read) ? buffer : null
          }
          const creation = Buffer.alloc(8)
          const unused = Buffer.alloc(8)
          const startSeconds = processTimes(handle, creation, unused, unused, unused) ? fileTimeSeconds(creation) : null
          const basic = Buffer.alloc(48)
          const returned = [0]
          if (queryProcess(handle, basicInfo, basic, basic.length, returned) !== 0) {
            return { cwd: null, commandLine: null, startSeconds }
          }
          const parameters = readBlock(readAt, basic.readBigUInt64LE(8) + BigInt(0x20), 8)
          const parameterAddress = parameters?.readBigUInt64LE(0) ?? 0n
          const header = parameterAddress === 0n ? null : readAt(parameterAddress, environmentOffset + 8)
          let cwd: string | null = null
          let command: string | null = null
          let environment: string | null = null
          if (header) {
            const length = header.readUInt16LE(currentDirectoryOffset)
            const pathAddress = header.readBigUInt64LE(currentDirectoryOffset + 8)
            const path = length > 0 && length <= environmentPageBytes ? readAt(pathAddress, length) : null
            cwd = path ? trimDirectorySlash(path.toString('utf16le').replace(/\0+$/u, '')) : null
            const environmentAddress = header.readBigUInt64LE(environmentOffset)
            environment = environmentAddress === 0n ? '' : readEnvironment(readAt, environmentAddress)
          }
          command = commandText(queryProcess, handle)
          const commandLine = command === null || environment === null ? null : commandBuffer(command, environment)
          return { cwd, commandLine, startSeconds }
        } finally {
          closeHandle(handle)
        }
      },
      commandOf(pid) {
        const handle = openProcess(queryAccess, 0, pid)
        if (!handle) return null
        try {
          return commandText(queryProcess, handle)
        } finally {
          closeHandle(handle)
        }
      },
    }
  } catch {
    bindings = null
  }
  return bindings
}

/** The command line of `pid`, or null when it cannot be read. The open-file walk uses the same query. */
export function win32CommandLine(pid: number): string | null {
  if (pid <= 0) return null
  try {
    return loadBindings()?.commandOf(pid) ?? null
  } catch {
    // best-effort: a command line that cannot be read is unknown
    return null
  }
}

/**
 * The Windows walk. `identityOf` and `gitOf` are the repository comparison in openFileHolders,
 * passed in so this file does not import that module back. Null when a read fails.
 */
export function win32ScanOpenFiles(
  paths: string[],
  repo: string,
  identityOf: (repo: string) => RepoIdentity | null,
  gitOf: (pid: number, facts: GitProcessFacts, startSeconds: number | null, alive: boolean, repo: RepoIdentity) => RepoGit | null,
): OpenFileScan | null {
  try {
    const loaded = loadBindings()
    const identity = loaded ? identityOf(repo) : null
    if (!loaded || !identity) return null
    const holders: Record<string, number[]> = {}
    for (const path of paths) {
      const found = loaded.holdersOf(path)
      if (found === null) return null
      holders[path] = found
    }
    const repoGits: RepoGit[] = []
    const seen = new Set<number>()
    const walked = loaded.eachProcess((pid, exe) => {
      if (seen.has(pid) || !isGitExe(exe)) return
      seen.add(pid)
      const facts = loaded.factsOf(pid)
      const alive = pidAlive(pid)
      if (!facts) {
        if (!alive) return
        const counted = gitOf(pid, { cwd: null, commandLine: null }, null, true, identity)
        if (counted) repoGits.push(counted)
        return
      }
      const counted = gitOf(pid, { cwd: facts.cwd, commandLine: facts.commandLine }, facts.startSeconds, alive, identity)
      if (counted) repoGits.push(counted)
    })
    return walked ? { holders, repoGits } : null
  } catch {
    // best-effort: a Windows read that throws is unknown, so the sweep keeps the lock
    return null
  }
}
