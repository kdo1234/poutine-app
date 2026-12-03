import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { makeVault, removeFolder, tempFolder, writeVaultObject } from '../../../electron/testFixtures/indexServiceFixtures'
import { noteRecordFixture, taskRecordFixture } from '../../test/recordFixtures'
import { workspaceIndexSchemaVersion } from '../sqliteIndex'
import { unpackIndexValue } from '../readModel/client/wireValues'
import { createReaderHandler, createWriterHandler } from './workerHandlers'
import { nodeDeviceIndexPlatform } from './nodePlatform'
import { indexFileName, type IndexReadOutcome, type WorkerReply } from './protocol'

// The JavaScriptCore bundle of the device index (scripts/build-index-bundle.mjs;
// `index-bundle:check` keeps the committed copy current) runs in a bare context (only the JS
// built-ins JavaScriptCore has) over the host functions the iOS owner installs — here a Node
// stand-in over node:sqlite — and answers exactly as the shared handlers do on node:sqlite.

type Engine = {
  schemaVersion: number
  startWriter(optionsJson: string): void
  startReader(): void
  write(requestJson: string): string
  reader(requestJson: string): string
  read(op: string, argsJson: string, scopeJson: string): string
  vaultKeyForRoot(root: string): string
}

type HostValue = string | number | null | { $b: string }

/** The host functions, as the Swift owner implements them, over node:sqlite and node:fs. */
function nodeHost() {
  const connections = new Map<number, DatabaseSync>()
  let next = 1
  const params = (json: string) => (JSON.parse(json) as HostValue[]).map((value) => (value && typeof value === 'object' ? Buffer.from(value.$b, 'base64') : value))
  const encode = (value: unknown): HostValue => (value instanceof Uint8Array ? { $b: Buffer.from(value).toString('base64') } : value as HostValue)
  const db = (handle: number) => {
    const conn = connections.get(handle)
    if (!conn) throw new Error(`No connection ${handle}.`)
    return conn
  }
  const walk = (folder: string, files: string[]) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.')) walk(join(folder, entry.name), files)
      } else if (entry.isFile()) files.push(join(folder, entry.name))
    }
    return files
  }
  return {
    sqlOpen(path: string, readOnly: boolean, busyTimeoutMs: number, autoCheckpoint: boolean) {
      const conn = new DatabaseSync(path, readOnly ? { readOnly: true } : {})
      openDatabases.push(conn)
      conn.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`)
      if (!readOnly && path !== ':memory:') {
        conn.exec('PRAGMA journal_mode = WAL')
        conn.exec('PRAGMA synchronous = NORMAL')
        if (!autoCheckpoint) conn.exec('PRAGMA wal_autocheckpoint = 0')
      }
      connections.set(next, conn)
      return next++
    },
    sqlRun(handle: number, sql: string, paramsJson: string) {
      db(handle).prepare(sql).run(...(params(paramsJson) as never[]))
    },
    sqlAll(handle: number, sql: string, paramsJson: string) {
      const statement = db(handle).prepare(sql)
      const columns = statement.columns().map((column) => column.name)
      statement.setReturnArrays(true)
      const rows = (statement.all(...(params(paramsJson) as never[])) as unknown as unknown[][]).map((row) => row.map(encode))
      return JSON.stringify({ c: columns, r: rows })
    },
    sqlExec(handle: number, sql: string) {
      db(handle).exec(sql)
    },
    sqlClose(handle: number) {
      connections.get(handle)?.close()
      connections.delete(handle)
    },
    fileRead(path: string) {
      return existsSync(path) ? readFileSync(path, 'utf8') : null
    },
    fileList(root: string) {
      return walk(root, []).join('\n')
    },
    fileIsDirectory(path: string) {
      return existsSync(path) && statSync(path).isDirectory()
    },
    fileExists(path: string) {
      return existsSync(path)
    },
  }
}

/** A list answer's diagnostics carry its own duration. */
function withoutTimings(value: unknown) {
  const diagnostics = (value as { diagnostics?: Record<string, unknown> } | null)?.diagnostics
  if (diagnostics) delete diagnostics.durationMs
  return value
}

const folders: string[] = []
const openDatabases: DatabaseSync[] = []
function folder(prefix: string) {
  const path = tempFolder(prefix)
  folders.push(path)
  return path
}

afterEach(() => {
  for (const conn of openDatabases.splice(0)) {
    try { conn.close() } catch { /* sqlClose already closed it */ }
  }
  for (const path of folders.splice(0)) removeFolder(path)
})

describe('device index bundle for JavaScriptCore', () => {
  let source = ''

  beforeAll(() => {
    const built = spawnSync(process.execPath, ['scripts/build-index-bundle.mjs', '--print'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
    if (built.status !== 0) throw new Error(built.stderr)
    source = built.stdout
  })

  function engine(): Engine {
    const context: { PoutineIndexEngine?: Engine; __poutineIndexHost: ReturnType<typeof nodeHost> } = { __poutineIndexHost: nodeHost() }
    runInNewContext(source, context)
    if (!context.PoutineIndexEngine) throw new Error('The bundle defines no PoutineIndexEngine.')
    return context.PoutineIndexEngine
  }

  it('mints crypto-strength random values from the host\'s random bytes, and none without them', () => {
    const context = { __poutineIndexHost: nodeHost(), __poutineHostRandomBytes: (count: number) => randomBytes(count).toString('hex') }
    runInNewContext(source, context)
    expect(runInNewContext('crypto.randomUUID()', context)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    const drawn = runInNewContext('Array.from(crypto.getRandomValues(new Uint8Array(64)))', context) as number[]
    expect(new Set(drawn).size).toBeGreaterThan(16)
    const bare = { __poutineIndexHost: nodeHost() }
    runInNewContext(source, bare)
    expect(() => { runInNewContext('crypto.getRandomValues(new Uint8Array(4))', bare) }).toThrow(/no crypto random source/)
  })

  it('runs with no host globals but its own and answers as the shared handlers do on node:sqlite', () => {
    const root = makeVault(folder('poutine-bundle-vault-'), 'vault_bundle')
    for (let index = 0; index < 30; index += 1) writeVaultObject(root, taskRecordFixture({ id: `task_b${index}`, name: `Bundle harbor task ${index}`, updatedAt: `2026-10-${String(1 + (index % 28)).padStart(2, '0')}T00:00:00.000Z` }))
    writeVaultObject(root, noteRecordFixture({ id: 'note_b', body: 'Harbor notes' }))
    const file = (name: string) => join(folder(`poutine-bundle-${name}-`), indexFileName(workspaceIndexSchemaVersion))

    const writer = engine()
    expect(writer.schemaVersion).toBe(workspaceIndexSchemaVersion)
    expect(writer.vaultKeyForRoot(root)).toBe('vault_bundle')
    writer.startWriter(JSON.stringify({ rebuildChunkSize: 7 }))
    const bundled = file('jsc')
    const call = (command: unknown, jobId: number) => JSON.parse(writer.write(JSON.stringify({ jobId, command }))) as WorkerReply
    expect(call({ type: 'open', path: bundled }, 1)).toMatchObject({ ok: true })
    expect(call({ type: 'open-vault', vaultId: 'vault_bundle', root }, 2)).toMatchObject({ ok: true, value: { ok: true, vaultId: 'vault_bundle' } })
    const rebuilt = call({ type: 'rebuild', vaultId: 'vault_bundle', root, head: 'a'.repeat(40) }, 3)
    expect(rebuilt).toMatchObject({ ok: true, value: { read: 31, errors: [], indexedCommit: 'a'.repeat(40) } })

    // The same build on node:sqlite through the shared handlers.
    const reference = file('node')
    const nodeWriter = createWriterHandler(nodeDeviceIndexPlatform)
    nodeWriter({ jobId: 1, command: { type: 'open', path: reference } })
    nodeWriter({ jobId: 2, command: { type: 'open-vault', vaultId: 'vault_bundle', root } })
    nodeWriter({ jobId: 3, command: { type: 'rebuild', vaultId: 'vault_bundle', root, head: 'a'.repeat(40) } })
    const nodeReader = createReaderHandler(nodeDeviceIndexPlatform)
    nodeReader({ type: 'open', jobId: 1, path: reference })

    const reader = engine()
    reader.startReader()
    expect(JSON.parse(reader.reader(JSON.stringify({ type: 'open', jobId: 1, path: bundled })))).toMatchObject({ ok: true })
    const reads: Array<[string, unknown]> = [
      ['listRows', { input: { kind: 'task', page: { limit: 20, offset: 0 } } }],
      ['listRows', { input: { kind: 'task', search: 'harbor', page: { limit: 50, offset: 0 } } }],
      ['globalSearchRows', { query: 'harbor', options: { limit: 10 } }],
      ['indexTableCounts', {}],
      ['indexedVaultCommit', {}],
    ]
    for (const [op, args] of reads) {
      const jsc = unpackIndexValue(JSON.parse(reader.read(op, JSON.stringify(args), JSON.stringify('vault_bundle')))) as IndexReadOutcome
      const node = (nodeReader({ type: 'read', jobId: 2, op, args, scope: 'vault_bundle' }) as { value: IndexReadOutcome }).value
      expect(jsc.ok, `${op}: ${JSON.stringify(jsc)}`).toBe(true)
      expect(withoutTimings(jsc.ok && unpackIndexValue(jsc.value)), op).toEqual(withoutTimings(node.ok && unpackIndexValue(node.value)))
    }
    const unknown = JSON.parse(reader.read('noSuchOp', '{}', '"vault_bundle"')) as IndexReadOutcome
    expect(unknown).toMatchObject({ ok: false, reason: 'unknown-op' })
    // Windows cannot remove the folder while these connections still hold the index file.
    nodeWriter({ jobId: 9, command: { type: 'close' } })
    nodeReader({ type: 'close', jobId: 9 })
    writer.write(JSON.stringify({ jobId: 9, command: { type: 'close' } }))
    reader.reader(JSON.stringify({ type: 'close', jobId: 9 }))
  })
})
