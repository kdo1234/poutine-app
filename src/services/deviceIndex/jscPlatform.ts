import { nestedTransactionRunner, sqliteBusyTimeoutMs, sqlParams, type SqlConnection, type SqlRow, type SqlValue } from '../readModel/sqlConnection'
import { bytesFromBase64, base64FromBytes } from '../readModel/client/wireValues'
import type { DeviceIndexPlatform, VaultFileRead } from './platform'
import { errorMessage } from '../../domain/errors.ts'
import { decodeJsonOrThrow, isArrayOf, isShape, isStringArray } from '../../domain/jsonDecode'
import { markdownTextLines } from '../../domain/markdownLineEndings'

/**
 * The device index platform inside the iOS owner's JavaScriptCore contexts (`platform.ts`):
 * every connection is a native SQLite connection of the context's own thread and every file
 * read a native read, through the synchronous host functions the owner installs as
 * `globalThis.__poutineIndexHost` (`PoutineIndexEngine`, swift/PoutineIndexCore). Statements
 * and their answers cross as JSON text: parameters as an array (a BLOB as
 * `{ "$b": base64 }`), rows as `{ c: columns, r: rows }` (a BLOB the same way).
 */

export type PoutineIndexHost = {
  sqlOpen(path: string, readOnly: boolean, busyTimeoutMs: number, autoCheckpoint: boolean): number
  sqlRun(handle: number, sql: string, paramsJson: string): void
  sqlAll(handle: number, sql: string, paramsJson: string): string
  sqlExec(handle: number, sql: string): void
  sqlClose(handle: number): void
  /**
   * The file's text, or null when it does not exist (throws when it exists but can't be read, or
   * when its real path, every symlink resolved, is not inside the real `root`: SEC-1).
   */
  fileRead(path: string, root: string): string | null
  /** Every file under `root`, absolute paths joined by `\n`, skipping dot directories. */
  fileList(root: string): string
  fileIsDirectory(path: string): boolean
  fileExists(path: string): boolean
}

declare const __poutineIndexHost: PoutineIndexHost

function host(): PoutineIndexHost {
  if (typeof __poutineIndexHost === 'undefined') throw new Error('The device index host functions are not installed.')
  return __poutineIndexHost
}

function encodeParams(params: Parameters<SqlConnection['run']>[1]): string {
  if (!params || params.length === 0) return '[]'
  return JSON.stringify(sqlParams(params).map((value) => (value instanceof Uint8Array ? { $b: base64FromBytes(value) } : typeof value === 'bigint' ? Number(value) : value)))
}

function decodeValue(value: unknown): SqlValue {
  if (value && typeof value === 'object') {
    const encoded = (value as { $b?: unknown }).$b
    return typeof encoded === 'string' ? bytesFromBase64(encoded) : null
  }
  return value as SqlValue
}

function decodeRows(json: string): SqlRow[] {
  const { c: columns, r: rows } = decodeJsonOrThrow(json, isShape<{ c: string[]; r: unknown[][] }>({ c: isStringArray, r: isArrayOf((row): row is unknown[] => Array.isArray(row)) }))
  const out = Array.from({ length: rows.length }, (): SqlRow => ({}))
  for (let index = 0; index < rows.length; index += 1) {
    const values = rows[index] ?? []
    const row: SqlRow = {}
    for (let column = 0; column < columns.length; column += 1) {
      const value = values[column]
      const name = columns[column]
      if (name === undefined) continue
      row[name] = value !== null && typeof value === 'object' ? decodeValue(value) : value as SqlValue
    }
    out[index] = row
  }
  return out
}

function hostConnection(handle: number): SqlConnection {
  const api = host()
  const exec = (sql: string) => api.sqlExec(handle, sql)
  let open = true
  return {
    run(sql, params) {
      api.sqlRun(handle, sql, encodeParams(params))
    },
    all(sql, params) {
      return decodeRows(api.sqlAll(handle, sql, encodeParams(params)))
    },
    get(sql, params) {
      return decodeRows(api.sqlAll(handle, sql, encodeParams(params)))[0]
    },
    exec,
    transaction: nestedTransactionRunner(exec),
    close() {
      if (!open) return
      open = false
      api.sqlClose(handle)
    },
  }
}

export const jscDeviceIndexPlatform: DeviceIndexPlatform = {
  openConnection(path, options = {}) {
    return hostConnection(host().sqlOpen(path, options.readOnly === true, sqliteBusyTimeoutMs, options.autoCheckpoint !== false))
  },
  fileExists: (path) => host().fileExists(path),
  files: {
    read(path, root): VaultFileRead {
      try {
        const text = host().fileRead(path, root)
        return text === null ? { missing: true } : { text }
      } catch (error) {
        return { error: errorMessage(error) }
      }
    },
    list(root) {
      const joined = host().fileList(root)
      return joined ? markdownTextLines(joined) : []
    },
    isDirectory: (path) => host().fileIsDirectory(path),
  },
}
