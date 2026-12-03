/**
 * Electron's answer to one merge call from `PoutineGitRemote` (SYNC-2, SYNC-5).
 * The functions are the TypeScript entries the Swift bundles are built from.
 * A function argument is synchronous: the library is still inside the call.
 */
import '../../../src/domain/mergeEngineBundleEntry'
import '../../../src/domain/gitBackupPathsBundleEntry'
import '../../../src/services/vaultIdentityBundleEntry'
import { isRecord } from '../../../src/domain/unknownText'

export type EncodedValue =
  | { t: 'undefined' }
  | { t: 'null' }
  | { t: 'bool'; v: boolean }
  | { t: 'number'; v: number }
  | { t: 'string'; v: string }
  | { t: 'object' }

export type EncodedArg = EncodedValue | { t: 'fn'; id: number }

/** A JSON value this pipe encoded. A cast of `JSON.parse` is not a check. */
export function isEncodedValue(value: unknown): value is EncodedValue {
  if (!isRecord(value) || typeof value.t !== 'string') return false
  if (value.t === 'undefined' || value.t === 'null' || value.t === 'object') return true
  if (value.t === 'bool') return typeof value.v === 'boolean'
  if (value.t === 'number') return typeof value.v === 'number'
  if (value.t === 'string') return typeof value.v === 'string'
  return false
}

/** One call argument on the pipe, a value or a host function id. */
export function isEncodedArg(value: unknown): value is EncodedArg {
  if (!isRecord(value) || value.t !== 'fn') return isEncodedValue(value)
  return typeof value.id === 'number'
}

/** The pipe this worker reads. A process that is not a worker has no port. */
export function workerThreadPort<T>(port: T | null): T {
  if (port === null) throw new Error('remoteGitCallWorker runs as a worker thread.')
  return port
}

type HostGlobal = Record<string, unknown>

function hostGlobal(name: string): HostGlobal | null {
  const hosts = globalThis as { PoutineMerge?: HostGlobal; PoutineVaultIdentity?: HostGlobal; PoutineGitBackupPaths?: HostGlobal }
  if (name === 'PoutineMerge') return hosts.PoutineMerge ?? null
  if (name === 'PoutineVaultIdentity') return hosts.PoutineVaultIdentity ?? null
  if (name === 'PoutineGitBackupPaths') return hosts.PoutineGitBackupPaths ?? null
  return null
}

export function encodeNative(value: unknown): EncodedValue {
  if (value === undefined) return { t: 'undefined' }
  if (value === null) return { t: 'null' }
  if (typeof value === 'boolean') return { t: 'bool', v: value }
  if (typeof value === 'number') return { t: 'number', v: value }
  if (typeof value === 'string') return { t: 'string', v: value }
  return { t: 'object' }
}

function decodeNative(value: EncodedValue): unknown {
  switch (value.t) {
    case 'undefined':
    case 'object':
      return undefined
    case 'null':
      return null
    case 'bool':
    case 'number':
    case 'string':
      return value.v
    default:
      return undefined
  }
}

/** Runs `global.method` and encodes the return. `callFunction` answers a resolver argument. */
export function dispatchGitCall(
  globalName: string,
  method: string,
  args: readonly EncodedArg[],
  callFunction: (id: number, args: EncodedValue[]) => EncodedValue,
): EncodedValue {
  const global = hostGlobal(globalName)
  if (!global) throw new Error(`defines no ${globalName}`)
  const fn = global[method]
  if (typeof fn !== 'function') throw new Error(`defines no ${globalName}.${method}`)
  const values = args.map((arg) => {
    if (arg.t === 'fn') {
      const id = arg.id
      return (...received: unknown[]) => decodeNative(callFunction(id, received.map(encodeNative)))
    }
    return decodeNative(arg)
  })
  return encodeNative(fn.apply(global, values))
}

export function readHostProperty(globalName: string, name: string): EncodedValue {
  const global = hostGlobal(globalName)
  if (!global) throw new Error(`defines no ${globalName}`)
  return encodeNative(global[name])
}
