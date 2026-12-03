import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeVault, removeFolder, tempFolder, writeVaultObject } from '../../../electron/testFixtures/indexServiceFixtures'
import { indexedVaultStates } from '../readModel/deviceIndexState'
import { readModelFtsTables } from '../readModel/schema'
import type { SqlConnection } from '../readModel/sqlConnection'
import { validateConfiguredReadModelRows } from '../readModel/validation'
import { readModelDb } from '../readModel/vaultScope'
import { noteRecordFixture, personRecordFixture, projectRecordFixture, sourceRecordFixture, taskRecordFixture } from '../../test/recordFixtures'
import { openIndexReader } from './indexReader'
import { slashPath } from '../../domain/vaultPathIdentity'
import { IndexWriter, vaultKeyForRootFrom } from './indexWriter'
import { nodeDeviceIndexPlatform } from './nodePlatform'
import { indexFileName, unpackIndexValue, usageFileName } from './protocol'
import { indexReadMessage } from '../readModel/client/indexWireProtocol'
import { usageStoreSchemaVersion, workspaceIndexSchemaVersion } from '../sqliteIndex'
import { at } from '../../test/at';

const folders: string[] = []
function folder(prefix: string) {
  const path = tempFolder(prefix)
  folders.push(path)
  return path
}

afterEach(() => {
  for (const path of folders.splice(0)) removeFolder(path)
})

function seededVault(count: number) {
  const root = makeVault(folder('poutine-writer-vault-'), 'vault_chunks')
  for (let index = 0; index < count; index += 1) writeVaultObject(root, taskRecordFixture({ id: `task_${String(index).padStart(3, '0')}`, name: `Chunked task ${index}` }))
  return root
}

/**
 * The node platform with every statement the writer's connections run (`run`, `all`, `get`,
 * `exec`) passed to `onStatement` first; `connections` gets each raw connection by its path, to
 * ask SQLite about a statement without counting it.
 */
function countingPlatform(onStatement: (sql: string, params: readonly unknown[] | undefined) => void, connections = new Map<string, SqlConnection>()): typeof nodeDeviceIndexPlatform {
  return {
    ...nodeDeviceIndexPlatform,
    openConnection: (path, options) => {
      const conn = nodeDeviceIndexPlatform.openConnection(path, options)
      connections.set(path, conn)
      return new Proxy(conn, {
        get(target, key) {
          const value = Reflect.get(target, key, target)
          if (key !== 'all' && key !== 'run' && key !== 'get' && key !== 'exec') return typeof value === 'function' ? value.bind(target) : value
          return (sql: string, params?: readonly unknown[]) => {
            onStatement(sql, params)
            return (value as (sql: string, params?: readonly unknown[]) => unknown).call(target, sql, params)
          }
        },
      })
    },
  }
}

/** A vault of `count` objects on disk: a tenth projects, three in five tasks, the rest notes with a body. */
function mixedVault(count: number) {
  const root = makeVault(folder('poutine-writer-mixed-'), 'vault_mixed')
  const words = ['harbor', 'lantern', 'meadow', 'quartz', 'ember', 'willow', 'cobalt', 'ridge']
  const projects = Math.ceil(count / 10)
  const tasks = Math.round(count * 0.6)
  for (let index = 0; index < projects; index += 1) writeVaultObject(root, projectRecordFixture({ id: `project_${index}`, name: `Project ${words[index % 8]} ${index}` }))
  for (let index = 0; index < tasks; index += 1) writeVaultObject(root, taskRecordFixture({ id: `task_${String(index).padStart(5, '0')}`, name: `Task ${words[index % 8]} ${index}`, projectId: `project_${index % projects}` }))
  for (let index = 0; index < count - projects - tasks; index += 1) writeVaultObject(root, noteRecordFixture({ id: `note_${String(index).padStart(5, '0')}`, body: `${words[index % 8]} note ${index}\n${Array.from({ length: 30 }, (_, word) => words[(index + word) % 8]).join(' ')} [[task_${String(index).padStart(5, '0')}]]` }))
  return root
}

/**
 * The work of rebuilding a `count`-object vault, counted instead of timed: each statement's SQL
 * and how often it ran, and SQLite's query plan of each (with its first run's parameters).
 */
function rebuildWork(count: number, rebuildChunkSize: number) {
  const root = mixedVault(count)
  const runs = new Map<string, { count: number; params: readonly unknown[] | undefined }>()
  const connections = new Map<string, SqlConnection>()
  let counting = false
  const platform = countingPlatform((sql, params) => {
    if (!counting) return
    const seen = runs.get(sql)
    if (seen) seen.count += 1
    else runs.set(sql, { count: 1, params })
  }, connections)
  const path = join(folder('poutine-writer-work-'), indexFileName(workspaceIndexSchemaVersion))
  const writer = IndexWriter.open(platform, path, { rebuildChunkSize })
  try {
    writer.openVault('vault_mixed', root)
    counting = true
    const result = writer.rebuild({ vaultId: 'vault_mixed', root, head: null })
    counting = false
    expect(result).toMatchObject({ read: count, errors: [] })
    const plans = new Map<string, string[]>()
    for (const [sql, run] of runs) {
      if (/^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|PRAGMA)\b/iu.test(sql) || sql.includes(';')) continue
      plans.set(sql, connections.get(path)!.all(`EXPLAIN QUERY PLAN ${sql}`, run.params as never).map((row) => String(row.detail)))
    }
    return { runs, plans, total: [...runs.values()].reduce((sum, run) => sum + run.count, 0) }
  } finally {
    writer.close()
  }
}

/** The node platform, with `path`'s connection reporting each close and the options it was opened with. */
function watchedIndexPlatform(path: string, onClose: () => void, onOpen?: (options: Parameters<typeof nodeDeviceIndexPlatform.openConnection>[1]) => void): typeof nodeDeviceIndexPlatform {
  return {
    ...nodeDeviceIndexPlatform,
    openConnection: (openedPath, openedOptions) => {
      const conn = nodeDeviceIndexPlatform.openConnection(openedPath, openedOptions)
      if (openedPath !== path) return conn
      onOpen?.(openedOptions)
      return new Proxy(conn, {
        get(target, key) {
          const value = Reflect.get(target, key, target)
          if (key === 'close') return () => { onClose(); return target.close() }
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
    },
  }
}

/** A plan step that reads a whole real table or index (not a SEARCH, not a virtual table's own index). */
const fullScan = /^SCAN (?!CONSTANT ROW)(?!.*VIRTUAL TABLE)/u

function taskIds(writer: IndexWriter) {
  const conn = nodeDeviceIndexPlatform.openConnection(writer.path, { readOnly: true })
  try {
    return conn.all('SELECT id FROM task WHERE vault_id = ? ORDER BY id', ['vault_chunks']).map((row) => String(row.id))
  } finally {
    conn.close()
  }
}

describe('device index writer (shared by both owners)', () => {
  it('creates usage-vN with user_version N and leaves a pre-existing usage.sqlite byte for byte', () => {
    const dir = folder('poutine-writer-usage-')
    const oldPath = join(dir, 'usage.sqlite')
    const oldBytes = Buffer.from('usage-history-left-unread\n')
    writeFileSync(oldPath, oldBytes)
    const opened: string[] = []
    const recording: typeof nodeDeviceIndexPlatform = {
      ...nodeDeviceIndexPlatform,
      openConnection: (path, options) => {
        opened.push(path)
        return nodeDeviceIndexPlatform.openConnection(path, options)
      },
      fileExists: (path) => {
        opened.push(path)
        return nodeDeviceIndexPlatform.fileExists(path)
      },
    }
    const writer = IndexWriter.open(recording, join(dir, indexFileName(workspaceIndexSchemaVersion)))
    try {
      writer.store({
        kind: 'log-usage',
        vaultId: 'vault_usage',
        record: { id: 'usage_1', provider: 'ollama', model: 'm', inputTokens: 1, outputTokens: 2, latencyMs: 3, prompt: 'p', response: 'r', status: 'ok', createdAt: '2026-08-01T00:00:00.000Z' },
      })
      const names = opened.map((path) => basename(path))
      expect(names).not.toContain('usage.sqlite')
      expect(names).toContain(usageFileName(usageStoreSchemaVersion))
      const usage = nodeDeviceIndexPlatform.openConnection(join(dir, usageFileName(usageStoreSchemaVersion)), { readOnly: true })
      try {
        expect(Number(Object.values(usage.get('pragma user_version') ?? {})[0])).toBe(usageStoreSchemaVersion)
        expect(Number(usage.get('SELECT count(*) AS n FROM usage_logs')?.n)).toBe(1)
      } finally {
        usage.close()
      }
      const left = readFileSync(oldPath)
      expect(statSync(oldPath).size).toBe(oldBytes.length)
      expect(createHash('sha256').update(left).digest('hex')).toBe(createHash('sha256').update(oldBytes).digest('hex'))
    } finally {
      writer.close()
    }
  })

  it('binds a bulk change in bounded statements, so it fits any SQLite bound-variable limit (PF3; indexWriter.load.test.ts is the capacity run)', () => {
    const root = seededVault(0)
    let widest = 0
    const recording = countingPlatform((_, params) => { widest = Math.max(widest, params?.length ?? 0) })
    const writer = IndexWriter.open(recording, join(folder('poutine-writer-bound-'), indexFileName(workspaceIndexSchemaVersion)))
    try {
      writer.openVault('vault_chunks', root)
      const paths = Array.from({ length: 5_000 }, (_, index) => `task/task_gone${String(index).padStart(5, '0')}.toml`)
      expect(writer.apply({ vaultId: 'vault_chunks', root, changes: paths.map((path) => ({ path, status: 'D' })), source: 'sync' })).toMatchObject({ errors: [] })
      // 5,000 paths in one statement would bind 5,000+; every statement stays far under the 32,766 of the vendored iOS SQLite (MAX_VARIABLE_NUMBER in sqlite-version.json).
      expect(widest).toBeGreaterThan(0)
      expect(widest).toBeLessThanOrEqual(1_000)
    } finally {
      writer.close()
    }
  })

  it('rebuilds in chunks to the same rows as one transaction, pruning files that are gone', () => {
    const root = seededVault(120)
    const single = IndexWriter.open(nodeDeviceIndexPlatform, join(folder('poutine-writer-single-'), indexFileName(workspaceIndexSchemaVersion)))
    const chunked = IndexWriter.open(nodeDeviceIndexPlatform, join(folder('poutine-writer-chunked-'), indexFileName(workspaceIndexSchemaVersion)), { rebuildChunkSize: 50 })
    for (const writer of [single, chunked]) {
      writer.openVault('vault_chunks', root)
      const result = writer.rebuild({ vaultId: 'vault_chunks', root, head: 'c'.repeat(40) })
      expect(result).toMatchObject({ read: 120, errors: [], indexedCommit: 'c'.repeat(40), indexVersion: 1 })
      expect(result.changed).toHaveLength(120)
    }
    expect(taskIds(chunked)).toEqual(taskIds(single))
    expect(indexedVaultStates((chunked as unknown as { conn: never }).conn)).toEqual([{ vaultId: 'vault_chunks', root, built: true }])

    rmSync(join(root, 'task', 'task_000.toml'))
    const again = chunked.rebuild({ vaultId: 'vault_chunks', root, head: 'd'.repeat(40) })
    // Unchanged files skip; the gone one is deleted.
    expect(again.changed).toEqual([{ kind: 'task', id: 'task_000' }])
    expect(taskIds(chunked)).toHaveLength(119)
    single.close()
    chunked.close()
  })

  it('rebuilds with work linear in the vault: twice the objects run at most about twice the statements, and no statement run per object scans a table (counted, not timed; tests/perf/indexService.perf.test.ts times it)', () => {
    const small = rebuildWork(300, 100)
    const large = rebuildWork(600, 100)
    // Linear work doubles; a quadratic step (a statement per pair of objects, or a growing
    // statement count per object) quadruples.
    expect(large.total / small.total).toBeLessThan(2.5)
    const grew = [...large.runs].filter(([sql, run]) => run.count / (small.runs.get(sql)?.count ?? 1) >= 2.5).map(([sql, run]) => `${run.count}x (${small.runs.get(sql)?.count ?? 0}x at half the size): ${sql}`)
    expect(grew).toEqual([])
    // A statement run once per object (more often than once per chunk) must find its rows through
    // an index: a full scan per object is quadratic in the vault even at a flat statement count.
    const perObject = [...large.runs].filter(([, run]) => run.count > 60)
    expect(perObject.length).toBeGreaterThan(0)
    const scans = perObject.flatMap(([sql]) => (large.plans.get(sql) ?? []).filter((step) => fullScan.test(step)).map((step) => `${step}: ${sql}`))
    expect(scans).toEqual([])
  })

  it('reports a note body change as a transition only when a body links a task (TIN1: ticks made outside the editor)', () => {
    const root = seededVault(1)
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(folder('poutine-writer-notes-'), indexFileName(workspaceIndexSchemaVersion)))
    writer.openVault('vault_chunks', root)
    writer.rebuild({ vaultId: 'vault_chunks', root, head: null })
    const unticked = '- [ ] [Pay rent](poutine://object/task_000)'
    const linkedPath = writeVaultObject(root, noteRecordFixture({ id: 'note_linked', body: unticked }))
    const plainPath = writeVaultObject(root, noteRecordFixture({ id: 'note_plain', body: '- [ ] milk' }))
    const first = writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path: linkedPath, status: 'A' }, { path: plainPath, status: 'A' }], source: 'catch-up' })
    // A note the index did not hold before is no transition.
    expect(first.transitions).toEqual([])
    writeVaultObject(root, noteRecordFixture({ id: 'note_linked', body: unticked.replace('[ ]', '[x]') }))
    writeVaultObject(root, noteRecordFixture({ id: 'note_plain', body: '- [x] milk' }))
    const second = writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path: linkedPath, status: 'M' }, { path: plainPath, status: 'M' }], source: 'sync' })
    expect(second.transitions).toEqual([{ kind: 'note', id: 'note_linked', field: 'body', before: unticked, after: unticked.replace('[ ]', '[x]') }])
    writer.close()
  })

  it('records a queue commit only after reading every path it changed that no batch read (STORE-11)', () => {
    const root = seededVault(1)
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(folder('poutine-writer-commit-'), indexFileName(workspaceIndexSchemaVersion)))
    const aSource = ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(40))
    const a = at(aSource, 0)
    const b = at(aSource, 1)
    const c = at(aSource, 2)
    const d = at(aSource, 3)
    writer.openVault('vault_chunks', root)
    writer.rebuild({ vaultId: 'vault_chunks', root, head: a })
    const saved = writeVaultObject(root, taskRecordFixture({ id: 'task_saved', name: 'Saved' }))
    writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path: saved, status: 'A' }], source: 'queue' })
    // Saved again after the commit (still pending), and a file the queue never wrote (crash residue).
    writeVaultObject(root, taskRecordFixture({ id: 'task_saved', name: 'Saved again' }))
    writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path: saved, status: 'M' }], source: 'queue' })
    const residue = writeVaultObject(root, taskRecordFixture({ id: 'task_residue', name: 'Residue' }))
    const batches = writer.stats.writeBatches
    const first = writer.recordCommit({ vaultId: 'vault_chunks', root, from: a, head: b, changes: [{ path: saved, status: 'A' }, { path: residue, status: 'A' }], pending: [saved] })
    expect(first).toMatchObject({ source: 'commit', read: 1, indexedCommit: b, changed: [{ kind: 'task', id: 'task_residue' }] })
    expect(writer.stats.writeBatches).toBe(batches + 1)
    // The save is no longer pending but a batch read it: the commit records with no batch (S21e).
    expect(writer.recordCommit({ vaultId: 'vault_chunks', root, from: b, head: c, changes: [{ path: saved, status: 'M' }], pending: [] })).toMatchObject({ read: 0, indexedCommit: c, changed: [] })
    expect(writer.stats.writeBatches).toBe(batches + 1)
    // Two queue batches and no commit re-read: the stats tell the commit's read apart.
    expect(writer.stats.indexedPaths.vault_chunks?.[saved]).toBe(2)
    expect(writer.stats.commitReadPaths.vault_chunks).toEqual({ [residue]: 1 })
    writeFileSync(join(root, residue), 'format = "poutine.task.v1"\nid = = broken')
    const broken = writer.recordCommit({ vaultId: 'vault_chunks', root, from: c, head: d, changes: [{ path: residue, status: 'M' }], pending: [] })
    // A file it could not read: the commit is not recorded (the next commit or catch-up tries again).
    expect(broken).toMatchObject({ indexedCommit: c })
    expect(broken.errors).toHaveLength(1)
    expect(writer.recordCommit({ vaultId: 'vault_chunks', root, from: a, head: d, changes: [], pending: [] })).toMatchObject({ indexedCommit: c, read: 0 })
    writer.close()
  })

  it('a catch-up that records its commit forgets only the reads its diff names: a sync file left uncommitted', () => {
    const root = seededVault(1)
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(folder('poutine-writer-catch-up-'), indexFileName(workspaceIndexSchemaVersion)))
    const aSource = ['a', 'b', 'c'].map((letter) => letter.repeat(40))
    const a = at(aSource, 0)
    const b = at(aSource, 1)
    const c = at(aSource, 2)
    writer.openVault('vault_chunks', root)
    writer.rebuild({ vaultId: 'vault_chunks', root, head: a })
    // A sync reports two files: one its merge committed (in a..b), one it left uncommitted.
    const merged = writeVaultObject(root, taskRecordFixture({ id: 'task_merged', name: 'Merged' }))
    const uncommitted = writeVaultObject(root, taskRecordFixture({ id: 'task_uncommitted', name: 'Uncommitted' }))
    writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path: merged, status: 'A' }, { path: uncommitted, status: 'A' }], source: 'sync' })
    // A window's queue write (pending) lands before the catch-up that follows the report.
    const pending = writeVaultObject(root, taskRecordFixture({ id: 'task_pending', name: 'Pending' }))
    writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path: pending, status: 'A' }], source: 'queue' })
    const caughtUp = writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path: pending, status: 'M' }], head: b, source: 'catch-up', covered: [merged] })
    expect(caughtUp).toMatchObject({ indexedCommit: b, read: 1 })
    expect(writer.stats.indexedPaths.vault_chunks?.[uncommitted]).toBe(1)
    // The save commit stages the sync file a catch-up already noted and a file no batch read (crash residue).
    const residue = writeVaultObject(root, taskRecordFixture({ id: 'task_residue', name: 'Residue' }))
    const changes = [{ path: uncommitted, status: 'A' }, { path: residue, status: 'A' }]
    const batches = writer.stats.writeBatches
    const committed = writer.recordCommit({ vaultId: 'vault_chunks', root, from: b, head: c, changes, pending: [] })
    expect(committed).toMatchObject({ indexedCommit: c, read: 1 })
    expect(writer.stats.writeBatches).toBe(batches + 1)
    expect(committed.changed).toContainEqual({ kind: 'task', id: 'task_residue' })
    expect(writer.stats.indexedPaths.vault_chunks?.[uncommitted]).toBe(1)
    expect(writer.stats.indexedPaths.vault_chunks?.[merged]).toBe(1)
    writer.close()
  })

  it('records no commit and deletes nothing when a rebuild could not read every file', () => {
    const root = seededVault(3)
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(folder('poutine-writer-errors-'), indexFileName(workspaceIndexSchemaVersion)), { rebuildChunkSize: 2 })
    writer.openVault('vault_chunks', root)
    writer.rebuild({ vaultId: 'vault_chunks', root, head: 'e'.repeat(40) })
    rmSync(join(root, 'task', 'task_001.toml'))
    // A file that exists but does not parse is a read error.
    const broken = join(root, 'task', 'task_002.toml')
    writeFileSync(broken, 'format = "poutine.task.v1"\nid = [unterminated')
    const result = writer.rebuild({ vaultId: 'vault_chunks', root, head: 'f'.repeat(40) })
    // Read errors name the walker's `/` paths (PORT-1), not `path.join`'s separators.
    expect(result.errors.map((error) => error.path)).toEqual([slashPath(broken)])
    expect(result.indexedCommit).toBeNull()
    // Nothing was pruned: task_001 (gone) keeps its row until a complete scan.
    expect(taskIds(writer)).toEqual(['task_000', 'task_001', 'task_002'])
    writer.close()
  })

  it('reports a note body transition when only one side links a task', () => {
    const root = seededVault(1)
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(folder('poutine-writer-one-link-'), indexFileName(workspaceIndexSchemaVersion)))
    writer.openVault('vault_chunks', root)
    writer.rebuild({ vaultId: 'vault_chunks', root, head: null })
    const plain = 'milk and bread'
    const linked = '- [ ] [Pay rent](poutine://object/task_000)'
    const path = writeVaultObject(root, noteRecordFixture({ id: 'note_side', body: plain }))
    const added = writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path, status: 'A' }], source: 'queue' })
    expect(added.transitions).toEqual([])
    writeVaultObject(root, noteRecordFixture({ id: 'note_side', body: linked }))
    const gained = writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path, status: 'M' }], source: 'sync' })
    expect(gained.transitions).toEqual([{ kind: 'note', id: 'note_side', field: 'body', before: plain, after: linked }])
    writeVaultObject(root, noteRecordFixture({ id: 'note_side', body: plain }))
    const lost = writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path, status: 'M' }], source: 'sync' })
    expect(lost.transitions).toEqual([{ kind: 'note', id: 'note_side', field: 'body', before: linked, after: plain }])
    writer.close()
  })

  it('marks a vault built on a catch-up only, and counts each changed object once', () => {
    const root = seededVault(0)
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(folder('poutine-writer-built-'), indexFileName(workspaceIndexSchemaVersion)))
    writer.openVault('vault_chunks', root)
    expect(writer.vaults()).toEqual([{ vaultId: 'vault_chunks', root, built: false }])
    const path = writeVaultObject(root, taskRecordFixture({ id: 'task_built', name: 'Built later' }))
    const queued = writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path, status: 'A' }, { path, status: 'A' }], source: 'queue' })
    expect(queued.changed).toEqual([{ kind: 'task', id: 'task_built' }])
    expect(writer.vaults()).toEqual([{ vaultId: 'vault_chunks', root, built: false }])
    expect(writer.stats.indexedPaths.vault_chunks?.[path]).toBe(1)
    expect(writer.stats.indexedByVault.vault_chunks).toBe(1)
    const caughtUp = writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path, status: 'M' }], head: 'a'.repeat(40), source: 'catch-up' })
    expect(caughtUp.indexedCommit).toBe('a'.repeat(40))
    expect(writer.vaults()).toEqual([{ vaultId: 'vault_chunks', root, built: true }])
    expect(writer.stats.indexedByVault.vault_chunks).toBe(1)
    writer.close()
  })

  it('indexes a chat with its message text and counts the chat in the batch read', () => {
    const root = seededVault(1)
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(folder('poutine-writer-chat-'), indexFileName(workspaceIndexSchemaVersion)))
    writer.openVault('vault_chunks', root)
    writer.rebuild({ vaultId: 'vault_chunks', root, head: 'a'.repeat(40) })
    const chatId = 'chat_260509_120000_0a0a'
    const chatPath = `chat/${chatId}.json`
    mkdirSync(join(root, 'chat'))
    writeFileSync(join(root, chatPath), `${JSON.stringify({ format: 'poutine.chat.v1', id: chatId, title: 'Chat', createdAt: '2026-05-09T12:00:00.000Z', updatedAt: '2026-05-09T12:00:00.000Z', messages: [] })}\n`)
    writeFileSync(join(root, `chat/${chatId}.jsonl`), `${JSON.stringify({ id: 'msg_1', role: 'user', content: [{ type: 'text', text: 'launch checklist' }], createdAt: '2026-05-09T12:00:00.000Z', status: { type: 'complete', reason: 'stop' } })}\n`)
    const taskPath = writeVaultObject(root, taskRecordFixture({ id: 'task_withchat', name: 'With a chat' }))
    const applied = writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path: taskPath, status: 'A' }, { path: chatPath, status: 'A' }], source: 'sync' })
    expect(applied.read).toBe(2)
    expect(applied.changed).toEqual(expect.arrayContaining([{ kind: 'task', id: 'task_withchat' }, { kind: 'chat', id: chatId }]))
    expect(applied.changed).toHaveLength(2)
    expect(writer.stats.indexedByVault.vault_chunks).toBe(3)
    const conn = nodeDeviceIndexPlatform.openConnection(writer.path, { readOnly: true })
    try {
      expect(conn.all('SELECT id, messageText FROM chats WHERE vault_id = ?', ['vault_chunks'])).toEqual([{ id: chatId, messageText: 'launch checklist' }])
    } finally {
      conn.close()
    }
    writer.close()
  })

  it('does not remember a path it failed to read, and a rebuild forgets the paths read since the commit', () => {
    const root = seededVault(1)
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(folder('poutine-writer-reread-'), indexFileName(workspaceIndexSchemaVersion)))
    const heads = ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(40))
    const recorded = at(heads, 0)
    const missed = at(heads, 1)
    const advanced = at(heads, 2)
    const retriedHead = at(heads, 3)
    writer.openVault('vault_chunks', root)
    writer.rebuild({ vaultId: 'vault_chunks', root, head: recorded })
    const kept = writeVaultObject(root, taskRecordFixture({ id: 'task_kept', name: 'Kept' }))
    const brokenPath = writeVaultObject(root, taskRecordFixture({ id: 'task_broken', name: 'Readable once' }))
    writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path: kept, status: 'A' }, { path: brokenPath, status: 'A' }], source: 'queue' })
    writeFileSync(join(root, brokenPath), 'format = "poutine.task.v1"\nid = = broken')
    const failed = writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path: brokenPath, status: 'M' }], head: missed, source: 'catch-up', covered: [kept] })
    expect(failed.errors).toHaveLength(1)
    expect(failed.indexedCommit).toBe(recorded)
    // The catch-up did not record its commit, so the path it already read stays read.
    expect(writer.recordCommit({ vaultId: 'vault_chunks', root, from: recorded, head: advanced, changes: [{ path: kept, status: 'M' }], pending: [] })).toMatchObject({ read: 0, indexedCommit: advanced })
    writeVaultObject(root, taskRecordFixture({ id: 'task_broken', name: 'Readable again' }))
    const retried = writer.recordCommit({ vaultId: 'vault_chunks', root, from: advanced, head: retriedHead, changes: [{ path: brokenPath, status: 'M' }], pending: [] })
    expect(retried).toMatchObject({ read: 1, indexedCommit: retriedHead, changed: [{ kind: 'task', id: 'task_broken' }] })
    writer.rebuild({ vaultId: 'vault_chunks', root, head: 'e'.repeat(40) })
    writeVaultObject(root, taskRecordFixture({ id: 'task_kept', name: 'Kept, edited' }))
    const afterRebuild = writer.recordCommit({ vaultId: 'vault_chunks', root, from: 'e'.repeat(40), head: 'f'.repeat(40), changes: [{ path: kept, status: 'M' }], pending: [] })
    expect(afterRebuild).toMatchObject({ read: 1, changed: [{ kind: 'task', id: 'task_kept' }] })
    writer.close()
  })

  it('a sync that records its commit does not forget paths a batch already read', () => {
    const root = seededVault(1)
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(folder('poutine-writer-sync-head-'), indexFileName(workspaceIndexSchemaVersion)))
    writer.openVault('vault_chunks', root)
    writer.rebuild({ vaultId: 'vault_chunks', root, head: 'a'.repeat(40) })
    const kept = writeVaultObject(root, taskRecordFixture({ id: 'task_sync_kept', name: 'Already read' }))
    writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path: kept, status: 'A' }], source: 'queue' })
    const other = writeVaultObject(root, taskRecordFixture({ id: 'task_sync_other', name: 'Synced' }))
    const synced = writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path: other, status: 'A' }], head: 'b'.repeat(40), source: 'sync' })
    expect(synced.indexedCommit).toBe('b'.repeat(40))
    const committed = writer.recordCommit({ vaultId: 'vault_chunks', root, from: 'b'.repeat(40), head: 'c'.repeat(40), changes: [{ path: kept, status: 'M' }], pending: [] })
    expect(committed).toMatchObject({ read: 0, indexedCommit: 'c'.repeat(40), changed: [] })
    expect(writer.stats.indexedPaths.vault_chunks?.[kept]).toBe(1)
    writer.close()
  })

  it('forgets a catch-up path and a covered path, so the next commit reads both again', () => {
    const root = seededVault(1)
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(folder('poutine-writer-forget-both-'), indexFileName(workspaceIndexSchemaVersion)))
    writer.openVault('vault_chunks', root)
    writer.rebuild({ vaultId: 'vault_chunks', root, head: 'a'.repeat(40) })
    const merged = writeVaultObject(root, taskRecordFixture({ id: 'task_merged_again', name: 'Merged' }))
    const pending = writeVaultObject(root, taskRecordFixture({ id: 'task_pending_again', name: 'Pending' }))
    writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path: merged, status: 'A' }, { path: pending, status: 'A' }], source: 'queue' })
    const caughtUp = writer.apply({ vaultId: 'vault_chunks', root, changes: [{ path: pending, status: 'M' }], head: 'b'.repeat(40), source: 'catch-up', covered: [merged] })
    expect(caughtUp.indexedCommit).toBe('b'.repeat(40))
    writeVaultObject(root, taskRecordFixture({ id: 'task_merged_again', name: 'Merged again' }))
    writeVaultObject(root, taskRecordFixture({ id: 'task_pending_again', name: 'Pending again' }))
    const committed = writer.recordCommit({ vaultId: 'vault_chunks', root, from: 'b'.repeat(40), head: 'c'.repeat(40), changes: [{ path: merged, status: 'M' }, { path: pending, status: 'M' }], pending: [] })
    expect(committed.read).toBe(2)
    expect(committed.changed).toEqual(expect.arrayContaining([{ kind: 'task', id: 'task_merged_again' }, { kind: 'task', id: 'task_pending_again' }]))
    expect(writer.stats.indexedPaths.vault_chunks?.[merged]).toBe(2)
    expect(writer.stats.indexedPaths.vault_chunks?.[pending]).toBe(3)
    writer.close()
  })

  it('refuses an index file of another schema version, closing it, and opens with autocheckpoint off', () => {
    const dir = folder('poutine-writer-schema-')
    const path = join(dir, indexFileName(workspaceIndexSchemaVersion))
    const seeded = nodeDeviceIndexPlatform.openConnection(path)
    seeded.exec('pragma user_version = 2')
    seeded.close()
    let closes = 0
    let options: Parameters<typeof nodeDeviceIndexPlatform.openConnection>[1]
    const platform = watchedIndexPlatform(path, () => { closes += 1 }, (opened) => { options = opened })
    expect(() => IndexWriter.open(platform, path)).toThrow(`another index schema version than ${workspaceIndexSchemaVersion}`)
    expect(closes).toBe(1)
    expect(options).toEqual({ autoCheckpoint: false })
    const check = nodeDeviceIndexPlatform.openConnection(path, { readOnly: true })
    try {
      expect(Number(Object.values(check.get('pragma user_version') ?? {})[0])).toBe(2)
    } finally {
      check.close()
    }
  })

  it('reports whether an app-local store write changed embedding reads, and a checkpoint and close are real', () => {
    const root = seededVault(1)
    const indexPath = join(folder('poutine-writer-stores-'), indexFileName(workspaceIndexSchemaVersion))
    let closes = 0
    const writer = IndexWriter.open(watchedIndexPlatform(indexPath, () => { closes += 1 }), indexPath)
    const vaultId = 'vault_chunks'
    writer.openVault(vaultId, root)
    writer.rebuild({ vaultId, root, head: null })
    const row = { kind: 'task', id: 'task_000', sourceHash: 'h', vectors: [[1, 0, 0]] }
    expect(writer.store({ kind: 'embeddings-upsert', vaultId, model: 'm', rows: [row] })).toMatchObject({ vaultId, changed: true })
    expect(writer.store({ kind: 'embeddings-upsert', vaultId, model: 'm', rows: [] })).toMatchObject({ vaultId, changed: false })
    expect(writer.store({ kind: 'embeddings-prune', vaultId })).toMatchObject({ vaultId, changed: false })
    const taskPath = 'task/task_000.toml'
    rmSync(join(root, taskPath))
    writer.apply({ vaultId, root, changes: [{ path: taskPath, status: 'D' }], source: 'sync' })
    expect(writer.store({ kind: 'embeddings-prune', vaultId })).toMatchObject({ vaultId, changed: true })
    expect(writer.store({ kind: 'embeddings-prune', vaultId })).toMatchObject({ vaultId, changed: false })
    expect(writer.store({ kind: 'embeddings-clear', vaultId })).toMatchObject({ vaultId, changed: true })
    expect(writer.store({
      kind: 'log-usage',
      vaultId,
      record: { id: 'usage_store', provider: 'ollama', model: 'm', inputTokens: 1, outputTokens: 2, latencyMs: 3, prompt: 'p', response: 'r', status: 'ok', createdAt: '2026-08-01T00:00:00.000Z' },
    })).toMatchObject({ vaultId, changed: false })
    expect(writer.checkpoint('PASSIVE')).toMatchObject({ busy: false, log: expect.any(Number), checkpointed: expect.any(Number) })
    writer.close()
    expect(closes).toBe(1)
  })
})

function writerConn(writer: IndexWriter) {
  return (writer as unknown as { conn: SqlConnection }).conn
}

/** Rows of `vaultId` in every table of the file and its attached stores that holds a `vault_id` column. */
function rowsByTable(conn: SqlConnection, vaultId: string) {
  const counts: Record<string, number> = {}
  for (const database of conn.all("SELECT name FROM pragma_database_list WHERE name <> 'temp'").map((row) => String(row.name))) {
    for (const table of conn.all(`SELECT name FROM "${database}".sqlite_schema WHERE type = 'table'`).map((row) => String(row.name))) {
      if (!conn.all('SELECT name FROM pragma_table_info(?, ?)', [table, database]).some((column) => column.name === 'vault_id')) continue
      const count = Number(conn.get(`SELECT count(*) AS n FROM "${database}"."${table}" WHERE vault_id = ?`, [vaultId])?.n ?? 0)
      if (count > 0) counts[`${database}.${table}`] = count
    }
  }
  return counts
}

const unstampedSettings = 'format: poutine.settings.v1\nname: Test\nsystemPrompt: ""\n'
const embeddingModel = 'm'

function unstampedVault() {
  const root = folder('poutine-writer-unstamped-')
  mkdirSync(join(root, 'settings'), { recursive: true })
  writeFileSync(join(root, 'settings', 'settings.yaml'), unstampedSettings)
  writeVaultObject(root, projectRecordFixture({ id: 'project_harbor', name: 'Harbor project' }))
  writeVaultObject(root, taskRecordFixture({ id: 'task_harbor', name: 'Harbor task', projectId: 'project_harbor' }))
  writeVaultObject(root, taskRecordFixture({ id: 'task_plain', name: 'Plain task' }))
  writeVaultObject(root, noteRecordFixture({ id: 'note_harbor', body: 'Harbor notes about [[project_harbor]]' }))
  writeVaultObject(root, personRecordFixture({ id: 'person_riley', emails: ['riley@example.test'], primaryEmail: 'riley@example.test' }))
  // A standalone FTS table (an fts-only field): it holds vault_id itself.
  writeVaultObject(root, sourceRecordFixture({ id: 'source_harbor', name: 'Harbor source', readableText: 'The readable harbor text' }))
  return root
}

/** The reads a window makes of a vault: lists, search, links, people, FTS, embeddings, state. */
function vaultAnswers(path: string, vaultId: string) {
  const reader = openIndexReader(nodeDeviceIndexPlatform, path)
  try {
    const read = (op: string, args: unknown) => {
      const outcome = reader.executeReadOp(op, args, vaultId)
      if (!outcome.ok) throw new Error(indexReadMessage(outcome.reason))
      // Timings depend on the run, not the index.
      return JSON.parse(JSON.stringify(unpackIndexValue(outcome.value) ?? null, (key, value: unknown) => (key === 'durationMs' ? undefined : value))) as unknown
    }
    return {
      tasks: read('listRows', { input: { kind: 'task', page: { limit: 50, offset: 0 } } }),
      taskSearch: read('listRows', { input: { kind: 'task', search: 'harbor', page: { limit: 50, offset: 0 } } }),
      sourceSearch: read('listRows', { input: { kind: 'source', search: 'readable harbor', page: { limit: 50, offset: 0 } } }),
      globalSearch: read('globalSearchRows', { query: 'harbor', options: { limit: 20 } }),
      links: read('objectLinksTo', { toId: 'project_harbor' }),
      referrers: read('objectReferrers', { ids: ['project_harbor'] }),
      people: read('personIdsForEmail', { email: 'riley@example.test' }),
      embeddings: read('objectEmbeddingStats', { model: embeddingModel }),
      semantic: read('semanticSearchRows', { model: embeddingModel, queryVector: [1, 0, 0] }),
      counts: read('indexTableCounts', {}),
      commit: read('indexedVaultCommit', {}),
    }
  } finally {
    reader.close()
  }
}

function embedEverything(writer: IndexWriter, vaultId: string) {
  const reader = openIndexReader(nodeDeviceIndexPlatform, writer.path)
  const outcome = reader.executeReadOp('pendingEmbeddingTargets', { model: embeddingModel }, vaultId)
  reader.close()
  if (!outcome.ok) throw new Error(indexReadMessage(outcome.reason))
  const targets = unpackIndexValue(outcome.value) as Array<{ kind: string; id: string; sourceHash: string }>
  expect(targets.length).toBeGreaterThan(0)
  writer.store({ kind: 'embeddings-upsert', vaultId, model: embeddingModel, rows: targets.map((target) => ({ kind: target.kind, id: target.id, sourceHash: target.sourceHash, vectors: [[1, 0, 0]] })) })
  return targets.length
}

describe('device index writer: a vault stamped with its durable id', () => {
  it('re-keys the rows indexed under the path id to the durable id: no rebuild, every read answers under the new id and none under the old', () => {
    const root = unstampedVault()
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(folder('poutine-writer-rekey-'), indexFileName(workspaceIndexSchemaVersion)))
    const pathId = vaultKeyForRootFrom(nodeDeviceIndexPlatform, root)
    expect(writer.openVault(pathId, root)).toEqual({ ok: true, vaultId: pathId, root, indexedCommit: null })
    writer.rebuild({ vaultId: pathId, root, head: 'a'.repeat(40) })
    const embedded = embedEverything(writer, pathId)
    const before = vaultAnswers(writer.path, pathId)
    const empty = vaultAnswers(writer.path, 'vault_never_indexed')
    expect(before.embeddings).toMatchObject({ embedded, pending: 0 })
    expect((before.sourceSearch as { rows: unknown[] }).rows).toHaveLength(1)

    // The web layer stamps the durable id; the next open names it.
    makeVault(root, 'vault_durable')
    const opened = writer.openVault('vault_durable', root)
    expect(opened).toEqual({ ok: true, vaultId: 'vault_durable', root, indexedCommit: 'a'.repeat(40), rekeyed: { from: pathId, indexVersion: 1 }, retired: [pathId] })
    expect(writer.vaults()).toEqual([{ vaultId: 'vault_durable', root, built: true }])
    expect(vaultAnswers(writer.path, 'vault_durable')).toEqual(before)
    expect(vaultAnswers(writer.path, pathId)).toEqual(empty)
    const conn = writerConn(writer)
    expect(rowsByTable(conn, pathId)).toEqual({})
    expect(Object.keys(rowsByTable(conn, 'vault_durable'))).toEqual(expect.arrayContaining(['main.task', 'main.task_fts', 'main.source_fts', 'main.object_refs', 'main.person_emails', 'main.index_state', 'main.vaults', 'embeddings.object_embeddings']))

    // FTS5 integrity holds: external-content tables against their owner rows, standalone ones on their own.
    expect(validateConfiguredReadModelRows(readModelDb(conn, 'vault_durable')).issues.filter((issue) => issue.code === 'fts-index-mismatch')).toEqual([])
    for (const fts of readModelFtsTables()) {
      const check = fts.contentTable ? `INSERT INTO "${fts.tableName}" ("${fts.tableName}", rank) VALUES ('integrity-check', 1)` : `INSERT INTO "${fts.tableName}" ("${fts.tableName}") VALUES ('integrity-check')`
      expect(() => conn.run(check), fts.tableName).not.toThrow()
    }

    // The catch-up that follows applies only what really changed.
    writeVaultObject(root, taskRecordFixture({ id: 'task_plain', name: 'Plain task, edited', updatedAt: '2026-10-20T08:00:00.000Z' }))
    const caughtUp = writer.apply({ vaultId: 'vault_durable', root, changes: [{ path: 'settings/settings.yaml', status: 'M' }, { path: 'task/task_plain.toml', status: 'M' }], head: 'b'.repeat(40), source: 'catch-up' })
    expect(caughtUp).toMatchObject({ changed: [{ kind: 'task', id: 'task_plain' }], indexVersion: 2, indexedCommit: 'b'.repeat(40), errors: [] })
    writer.close()
  })

  it('retires the path id as before when the durable id already holds rows', () => {
    const root = unstampedVault()
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(folder('poutine-writer-rekey-conflict-'), indexFileName(workspaceIndexSchemaVersion)))
    const pathId = vaultKeyForRootFrom(nodeDeviceIndexPlatform, root)
    writer.openVault(pathId, root)
    writer.rebuild({ vaultId: pathId, root, head: 'a'.repeat(40) })
    // Vectors already stored under the durable id (an app-local store outlives an index file).
    writer.store({ kind: 'embeddings-upsert', vaultId: 'vault_durable', model: embeddingModel, rows: [{ kind: 'task', id: 'task_harbor', sourceHash: 'x', vectors: [[1, 0, 0]] }] })
    makeVault(root, 'vault_durable')
    expect(writer.openVault('vault_durable', root)).toEqual({ ok: true, vaultId: 'vault_durable', root, indexedCommit: null, retired: [pathId] })
    expect(writer.vaults()).toEqual([{ vaultId: 'vault_durable', root, built: false }])
    expect(rowsByTable(writerConn(writer), pathId)).toEqual({})
    writer.close()
  })

  it('treats two Windows spellings of one folder as the same vault, not a copy of itself', () => {
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(folder('poutine-writer-win-root-'), indexFileName(workspaceIndexSchemaVersion)))
    const backslash = 'C:\\Vaults\\Work'
    const forward = 'C:/Vaults/Work'
    expect(writer.openVault('vault_work', backslash)).toMatchObject({ ok: true, root: backslash })
    expect(writer.openVault('vault_work', forward)).toEqual(expect.objectContaining({ ok: true, vaultId: 'vault_work', root: backslash }))
    expect(writer.vaults().map((vault) => vault.vaultId)).toEqual(['vault_work'])
    writer.close()
  })

  it('re-keys nothing for a copy given its own identity: the copy was refused, so it holds no rows, and the original keeps its own', () => {
    const original = makeVault(folder('poutine-writer-original-'), 'vault_original')
    writeVaultObject(original, taskRecordFixture({ id: 'task_original', name: 'Original task' }))
    const copy = makeVault(folder('poutine-writer-copy-'), 'vault_original')
    writeVaultObject(copy, taskRecordFixture({ id: 'task_original', name: 'Original task' }))
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(folder('poutine-writer-copy-index-'), indexFileName(workspaceIndexSchemaVersion)))
    writer.openVault('vault_original', original)
    writer.rebuild({ vaultId: 'vault_original', root: original, head: 'a'.repeat(40) })
    expect(writer.openVault('vault_original', copy)).toMatchObject({ ok: false, code: 'vault-root-conflict' })
    makeVault(copy, 'vault_copy')
    expect(writer.openVault('vault_copy', copy)).toEqual({ ok: true, vaultId: 'vault_copy', root: copy, indexedCommit: null })
    expect(writer.vaults()).toEqual([{ vaultId: 'vault_copy', root: copy, built: false }, { vaultId: 'vault_original', root: original, built: true }])
    expect(rowsByTable(writerConn(writer), 'vault_copy')).toEqual({ 'main.vaults': 1 })
    expect(rowsByTable(writerConn(writer), 'vault_original')['main.task']).toBe(1)
    writer.close()
  })

  it('forgets a vault the device no longer knows: every row of every id indexed from its folder goes, another vault keeps its own', () => {
    const gone = makeVault(folder('poutine-writer-forgotten-'), 'vault_gone')
    writeVaultObject(gone, taskRecordFixture({ id: 'task_gone', name: 'Gone task' }))
    writeVaultObject(gone, noteRecordFixture({ id: 'note_gone' }))
    const kept = makeVault(folder('poutine-writer-kept-'), 'vault_kept')
    writeVaultObject(kept, taskRecordFixture({ id: 'task_kept', name: 'Kept task' }))
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(folder('poutine-writer-forget-index-'), indexFileName(workspaceIndexSchemaVersion)))
    for (const [vaultId, root] of [['vault_gone', gone], ['vault_kept', kept]] as const) {
      writer.openVault(vaultId, root)
      writer.rebuild({ vaultId, root, head: 'a'.repeat(40) })
    }
    writer.store({ kind: 'embeddings-upsert', vaultId: 'vault_gone', model: embeddingModel, rows: [{ kind: 'task', id: 'task_gone', sourceHash: 'x', vectors: [[1, 0, 0]] }] })
    expect(rowsByTable(writerConn(writer), 'vault_gone')['main.task']).toBe(1)

    expect(writer.forgetVaultRoot(gone)).toEqual({ root: gone, forgotten: ['vault_gone'] })
    expect(rowsByTable(writerConn(writer), 'vault_gone')).toEqual({})
    expect(writer.vaults()).toEqual([{ vaultId: 'vault_kept', root: kept, built: true }])
    expect(rowsByTable(writerConn(writer), 'vault_kept')['main.task']).toBe(1)
    // Nothing indexed from a folder: nothing to forget.
    expect(writer.forgetVaultRoot(gone)).toEqual({ root: gone, forgotten: [] })
    writer.close()
  })
})
