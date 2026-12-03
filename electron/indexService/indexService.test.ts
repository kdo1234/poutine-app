import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openNodeSqliteConnection } from '../../src/services/readModel/nodeSqliteConnection'
import { indexedVaultRoots } from '../../src/services/readModel/deviceIndexState'
import { indexedVaultCommit, installPoutineIndexSchema, openPoutineIndex, usageStoreSchemaVersion, workspaceIndexSchemaVersion } from '../../src/services/sqliteIndex'
import { noteRecordFixture, projectRecordFixture, taskRecordFixture } from '../../src/test/recordFixtures'
import { makeVault, removeFolder, startTestService, tempFolder, windowPort, writeVaultObject } from '../testFixtures/indexServiceFixtures'
import type { IndexChangedEvent, IndexWriteResult, OpenVaultResult } from '../../src/services/deviceIndex/protocol'
import { indexFileName, packIndexValue, unpackIndexValue, usageFileName } from '../../src/services/deviceIndex/protocol'
import { indexReadMessage } from '../../src/services/readModel/client/indexWireProtocol'
import { holdsOtherSchema } from './indexService'
import { at } from '../../src/test/at';

const folders: string[] = []
function folder(prefix: string) {
  const path = tempFolder(prefix)
  folders.push(path)
  return path
}

afterEach(() => {
  for (const path of folders.splice(0)) removeFolder(path)
})

// The vaults the tests' window ports are bound to (SEC-1: a port reads only the vaults main bound it to).
const testVaults = ['vault_alpha', 'vault_beta', 'vault_pathderived', 'vault_reidentified', 'vault_stamped', 'vault_unknown']
const head1 = 'a'.repeat(40)
const head2 = 'b'.repeat(40)

async function serviceWithVault(vaultId = 'vault_alpha') {
  const userData = folder('poutine-index-service-')
  const root = makeVault(folder('poutine-index-vault-'), vaultId)
  const started = await startTestService(userData)
  return { userData, root, vaultId, ...started }
}

/** Opens a vault and builds it (empty or not): from then on its reads are served. */
async function openBuilt(request: Awaited<ReturnType<typeof startTestService>>['request'], vaultId: string, root: string, head: string | null = null) {
  await request({ type: 'open-vault', vaultId, root })
  return request<IndexWriteResult>({ type: 'rebuild', vaultId, root, head })
}

type ListResult = { rows: Array<{ id: string; title?: string }>; totalCount: number }

async function listIds(port: ReturnType<typeof windowPort>, kind: string, scope: string | string[], search?: string) {
  const outcome = await port.read('listRows', { input: { kind, ...(search ? { search } : {}), page: { limit: 50, offset: 0 } } }, scope).outcome
  if (!outcome.ok) throw new Error(indexReadMessage(outcome.reason))
  return (outcome.value as ListResult).rows.map((row) => row.id)
}

describe('device index service', () => {
  it('keeps one versioned file in its folder, its schema installed once (no DDL per write)', async () => {
    const { userData, root, vaultId, request, service } = await serviceWithVault()
    expect(service.file).toBe(join(userData, indexFileName(workspaceIndexSchemaVersion)))
    await request<OpenVaultResult>({ type: 'open-vault', vaultId, root })
    const probe = openNodeSqliteConnection(service.file, { readOnly: true })
    const schemaVersion = () => Number(probe.get('PRAGMA schema_version')?.schema_version)
    const before = schemaVersion()
    for (let index = 0; index < 5; index += 1) {
      const path = writeVaultObject(root, taskRecordFixture({ id: `task_${index}`, name: `Task number ${index}` }))
      await request({ type: 'apply', vaultId, root, changes: [{ path, status: 'A' }], source: 'queue' })
    }
    // Every DDL statement bumps schema_version; reader statements stay prepared.
    expect(schemaVersion()).toBe(before)
    expect(String(probe.get('PRAGMA journal_mode')?.journal_mode)).toBe('wal')
    probe.close()
    await service.shutdown()
  })

  it('indexes a queue write, a delete and a sync report from the files, broadcasting each batch once', async () => {
    const { root, vaultId, request, service, events } = await serviceWithVault()
    const port = windowPort()
    service.handle({ type: 'connect', portId: 'w1', vaultIds: testVaults }, [port.servicePort])
    port.subscribe()
    await openBuilt(request, vaultId, root)
    const first = writeVaultObject(root, taskRecordFixture({ id: 'task_ship', name: 'Ship the harbor plan' }))
    const second = writeVaultObject(root, noteRecordFixture({ id: 'note_plan', body: 'Harbor plan notes' }))
    const result = await request<IndexWriteResult>({ type: 'apply', vaultId, root, changes: [{ path: first, status: 'A' }, { path: second, status: 'A' }], source: 'queue' })
    expect(result).toMatchObject({ vaultId, source: 'queue', indexVersion: 1, read: 2, deleted: 0, errors: [] })
    expect(result.changed).toEqual([{ kind: 'task', id: 'task_ship' }, { kind: 'note', id: 'note_plan' }])
    await expect(listIds(port, 'task', vaultId, 'harbor')).resolves.toEqual(['task_ship'])

    rmSync(join(root, first))
    // A deleted file is gone from the index whether it is reported deleted or found missing.
    await request({ type: 'apply', vaultId, root, changes: [{ path: first, status: 'M' }], source: 'sync' })
    await expect(listIds(port, 'task', vaultId)).resolves.toEqual([])
    await expect(listIds(port, 'note', vaultId, 'harbor')).resolves.toEqual(['note_plan'])

    // The vault's build first made it readable (`*`); then one broadcast per batch.
    const changed = events.filter((event): event is { type: 'changed' } & IndexChangedEvent => event.type === 'changed' && event.source !== 'rebuild')
    expect(events.filter((event) => event.type === 'changed' && event.source === 'rebuild')).toEqual([{ type: 'changed', vaultId, indexVersion: 0, changed: [{ kind: '*' }], source: 'rebuild' }])
    expect(changed.map((event) => [event.indexVersion, event.changed])).toEqual([
      [1, [{ kind: 'task', id: 'task_ship' }, { kind: 'note', id: 'note_plan' }]],
      [2, [{ kind: 'task', id: 'task_ship' }]],
    ])
    expect(port.received.filter((message) => message.type === 'changed')).toHaveLength(3)
    // An unchanged file is read again but changes nothing: no new version, no broadcast.
    const unchanged = await request<IndexWriteResult>({ type: 'apply', vaultId, root, changes: [{ path: second, status: 'M' }], source: 'queue' })
    expect(unchanged).toMatchObject({ indexVersion: 2, changed: [] })
    expect(events.filter((event) => event.type === 'changed')).toHaveLength(3)
    const stats = await service.stats()
    expect(stats.indexedPaths[vaultId]).toEqual({ [first]: 2, [second]: 2 })
    await service.shutdown()
  })

  it('keeps the rows of a file it cannot read, and records the commit only when every file was read', async () => {
    const { root, vaultId, request, service, userData } = await serviceWithVault()
    await request({ type: 'open-vault', vaultId, root })
    const path = writeVaultObject(root, taskRecordFixture({ id: 'task_keep', name: 'Keep me' }))
    await request({ type: 'apply', vaultId, root, changes: [{ path, status: 'A' }], head: head1, source: 'catch-up' })
    writeFileSync(join(root, path), 'format = "poutine.task.v1"\nid = = broken')
    const broken = await request<IndexWriteResult>({ type: 'apply', vaultId, root, changes: [{ path, status: 'M' }], head: head2, source: 'catch-up' })
    expect(broken.errors).toHaveLength(1)
    expect(broken.indexedCommit).toBe(head1)
    const port = windowPort()
    service.handle({ type: 'connect', portId: 'w1', vaultIds: testVaults }, [port.servicePort])
    await expect(listIds(port, 'task', vaultId)).resolves.toEqual(['task_keep'])
    await service.shutdown()
    expect(userData).toBeTruthy()
  })

  it('records a queue commit only from the commit the vault is indexed up to, after reading what no batch read', async () => {
    const { root, vaultId, request, service, events } = await serviceWithVault()
    await request({ type: 'open-vault', vaultId, root })
    await request({ type: 'rebuild', vaultId, root, head: head1 })
    const saved = writeVaultObject(root, taskRecordFixture({ id: 'task_saved', name: 'Saved' }))
    await request({ type: 'apply', vaultId, root, changes: [{ path: saved, status: 'A' }], source: 'queue' })
    const outside = writeVaultObject(root, taskRecordFixture({ id: 'task_outside', name: 'Edited elsewhere' }))
    const changes = [{ path: saved, status: 'A' }, { path: outside, status: 'A' }]
    // From a commit the vault is not recorded at: nothing changes.
    await expect(request<IndexWriteResult>({ type: 'committed', vaultId, root, from: 'c'.repeat(40), head: 'd'.repeat(40), changes, pending: [] })).resolves.toMatchObject({ indexedCommit: head1, changed: [] })
    const batches = (await service.stats()).writeBatches
    const recorded = await request<IndexWriteResult>({ type: 'committed', vaultId, root, from: head1, head: head2, changes, pending: [] })
    // The commit reads only the path no batch read: the queue's save was read once, by its batch (S21e).
    expect(recorded).toMatchObject({ source: 'commit', indexedCommit: head2, read: 1, changed: [{ kind: 'task', id: 'task_outside' }] })
    expect((await service.stats()).writeBatches).toBe(batches + 1)
    expect((await service.stats()).indexedPaths[vaultId]).toEqual({ [saved]: 1, [outside]: 1 })
    expect(events.some((event) => event.type === 'changed' && event.source === 'commit')).toBe(true)
    await expect(request<OpenVaultResult>({ type: 'open-vault', vaultId, root })).resolves.toMatchObject({ ok: true, indexedCommit: head2 })
    await service.shutdown()
  })

  it('rebuilds a vault from all its files, pruning rows of files that are gone', async () => {
    const { root, vaultId, request, service } = await serviceWithVault()
    await request({ type: 'open-vault', vaultId, root })
    const gone = writeVaultObject(root, taskRecordFixture({ id: 'task_gone', name: 'Gone soon' }))
    writeVaultObject(root, projectRecordFixture({ id: 'project_stays', name: 'Stays' }))
    await request({ type: 'apply', vaultId, root, changes: [{ path: gone, status: 'A' }], source: 'queue' })
    unlinkSync(join(root, gone))
    const rebuilt = await request<IndexWriteResult>({ type: 'rebuild', vaultId, root, head: head1 })
    expect(rebuilt).toMatchObject({ source: 'rebuild', indexedCommit: head1 })
    const port = windowPort()
    service.handle({ type: 'connect', portId: 'w1', vaultIds: testVaults }, [port.servicePort])
    await expect(listIds(port, 'task', vaultId)).resolves.toEqual([])
    await expect(listIds(port, 'project', vaultId)).resolves.toEqual(['project_stays'])
    await service.shutdown()
  })

  /** A service holding two built vaults, `vault_alpha` and `vault_beta`, with one task each (`taskId` names it). */
  async function twoVaults(taskId: (vaultId: string) => string) {
    const userData = folder('poutine-index-service-')
    const alpha = makeVault(folder('poutine-index-vault-'), 'vault_alpha')
    const beta = makeVault(folder('poutine-index-vault-'), 'vault_beta')
    const started = await startTestService(userData)
    for (const [vaultId, root] of [['vault_alpha', alpha], ['vault_beta', beta]] as const) {
      await openBuilt(started.request, vaultId, root)
      const path = writeVaultObject(root, taskRecordFixture({ id: taskId(vaultId), name: `Shared ${vaultId}` }))
      await started.request({ type: 'apply', vaultId, root, changes: [{ path, status: 'A' }], source: 'queue' })
    }
    return started
  }

  it('holds every vault in the one file, each read in its own scope', async () => {
    // The same object id in both vaults (a copied vault keeps its ids).
    const { service } = await twoVaults(() => 'task_same')
    const port = windowPort()
    service.handle({ type: 'connect', portId: 'w1', vaultIds: testVaults }, [port.servicePort])
    await expect(listIds(port, 'task', 'vault_alpha', 'beta')).resolves.toEqual([])
    await expect(listIds(port, 'task', 'vault_beta', 'beta')).resolves.toEqual(['task_same'])
    await expect(listIds(port, 'task', ['vault_alpha', 'vault_beta'])).resolves.toEqual(['task_same', 'task_same'])
    const scopeless = await port.read('listRows', { input: { kind: 'task', page: { limit: 5, offset: 0 } } }, []).outcome
    expect(scopeless).toMatchObject({ ok: false, reason: 'scope' })
    const unknown = await port.read('dropEverything', {}, 'vault_alpha').outcome
    expect(unknown).toMatchObject({ ok: false, reason: 'unknown-op' })
    await service.shutdown()
  })

  it('serves a window only the vaults main bound its port to (SEC-1): another vault, an unbound port and a revoked vault are refused', async () => {
    const { request, service } = await twoVaults((vaultId) => `task_${vaultId}`)
    const page = { input: { kind: 'task', page: { limit: 5, offset: 0 } } }
    const port = windowPort()
    service.handle({ type: 'connect', portId: 'w1', vaultIds: ['vault_alpha'] }, [port.servicePort])
    await expect(listIds(port, 'task', 'vault_alpha')).resolves.toEqual(['task_vault_alpha'])
    // The attack: a window names a vault it never mounted in its read's scope.
    await expect(port.read('listRows', page, 'vault_beta').outcome).resolves.toMatchObject({ ok: false, reason: 'unavailable' })
    await expect(port.read('listRows', page, ['vault_alpha', 'vault_beta']).outcome).resolves.toMatchObject({ ok: false, reason: 'unavailable' })
    const unbound = windowPort()
    service.handle({ type: 'connect', portId: 'w2', vaultIds: [] }, [unbound.servicePort])
    await expect(unbound.read('listRows', page, 'vault_alpha').outcome).resolves.toMatchObject({ ok: false, reason: 'unavailable' })
    // Mounted later: readable; unmounted: refused again.
    await request({ type: 'port-vaults', portId: 'w2', vaultIds: ['vault_alpha', 'vault_beta'] })
    await expect(listIds(unbound, 'task', ['vault_alpha', 'vault_beta'])).resolves.toEqual(['task_vault_alpha', 'task_vault_beta'])
    await request({ type: 'port-vaults', portId: 'w2', vaultIds: ['vault_beta'] })
    await expect(unbound.read('listRows', page, 'vault_alpha').outcome).resolves.toMatchObject({ ok: false, reason: 'unavailable' })
    await service.shutdown()
  })

  it('tells a window granted a vault the version it already has, so a write made before the grant is not awaited forever', async () => {
    const userData = folder('poutine-index-service-')
    const beta = makeVault(folder('poutine-index-vault-'), 'vault_beta')
    const { request, service } = await startTestService(userData)
    await openBuilt(request, 'vault_beta', beta)
    const window = windowPort()
    service.handle({ type: 'connect', portId: 'w1', vaultIds: [] }, [window.servicePort])
    window.subscribe()
    // A write lands before the window's vault is granted: its broadcast skips the unbound port.
    const path = writeVaultObject(beta, taskRecordFixture({ id: 'task_early', name: 'Written before the grant' }))
    const written = await request<IndexWriteResult>({ type: 'apply', vaultId: 'vault_beta', root: beta, changes: [{ path, status: 'A' }], source: 'queue' })
    expect(written.changed).not.toEqual([])
    await request({ type: 'port-vaults', portId: 'w1', vaultIds: ['vault_beta'] })
    const granted = window.received.flatMap((message) => message.type === 'changed' ? [message.indexVersion] : [])
    expect(Math.max(...granted)).toBeGreaterThanOrEqual(written.indexVersion)
    await service.shutdown()
  })

  it('refuses a malformed window message without throwing, and keeps serving (SEC-1)', async () => {
    const { service } = await twoVaults((vaultId) => `task_${vaultId}`)
    const port = windowPort()
    service.handle({ type: 'connect', portId: 'w1', vaultIds: ['vault_alpha'] }, [port.servicePort])
    const refusals = [
      { type: 'store', id: 101 },
      { type: 'store', id: 102, command: { kind: 'log-usage', record: {} } },
      { type: 'store', id: 103, command: { kind: 'drop-tables', vaultId: 'vault_alpha' } },
      { type: 'read', id: 104, op: 'listRows', args: {}, scope: 42 },
      { type: 'read', id: 105, op: 'listRows', args: {}, scope: { vaultId: 'vault_alpha' } },
      { type: 'read', id: 106, args: {}, scope: 'vault_alpha' },
      { type: 'read', id: 107, op: 'listRows', args: {}, scope: [null] },
      { type: 'launch', id: 108 },
    ]
    for (const message of refusals) expect(() => port.sendRaw(message), JSON.stringify(message)).not.toThrow()
    for (const message of [null, 'read', 7, [], { type: 'read' }, { type: 'cancel' }, { id: 9 }]) expect(() => port.sendRaw(message), JSON.stringify(message)).not.toThrow()
    const answered = port.received.filter((message) => message.type === 'result')
    expect(answered.map((message) => message.type === 'result' && message.id)).toEqual(refusals.map((message) => message.id))
    expect(answered.every((message) => message.type === 'result' && !message.ok)).toBe(true)
    // The service is still up for this window.
    await expect(listIds(port, 'task', 'vault_alpha')).resolves.toEqual(['task_vault_alpha'])
    await service.shutdown()
  })

  it('sends a vault\'s change events only to the ports bound to that vault (SEC-1)', async () => {
    const userData = folder('poutine-index-service-')
    const alpha = makeVault(folder('poutine-index-vault-'), 'vault_alpha')
    const beta = makeVault(folder('poutine-index-vault-'), 'vault_beta')
    const { request, service } = await startTestService(userData)
    await openBuilt(request, 'vault_alpha', alpha)
    await openBuilt(request, 'vault_beta', beta)
    const alphaWindow = windowPort()
    const bothWindow = windowPort()
    service.handle({ type: 'connect', portId: 'wa', vaultIds: ['vault_alpha'] }, [alphaWindow.servicePort])
    service.handle({ type: 'connect', portId: 'wb', vaultIds: ['vault_alpha', 'vault_beta'] }, [bothWindow.servicePort])
    alphaWindow.subscribe()
    bothWindow.subscribe()
    const path = writeVaultObject(beta, taskRecordFixture({ id: 'task_beta_secret', name: 'Beta only' }))
    await request({ type: 'apply', vaultId: 'vault_beta', root: beta, changes: [{ path, status: 'A' }], source: 'queue' })
    const changedVaults = (port: ReturnType<typeof windowPort>) => port.received.flatMap((message) => message.type === 'changed' ? [message.vaultId] : [])
    expect(changedVaults(alphaWindow)).toEqual([])
    expect(changedVaults(bothWindow)).toEqual(['vault_beta'])
    await service.shutdown()
  })

  it('takes a window\'s store writes only for the vaults its port is bound to (SEC-1)', async () => {
    const { service } = await twoVaults((vaultId) => `task_${vaultId}`)
    const port = windowPort()
    service.handle({ type: 'connect', portId: 'w1', vaultIds: ['vault_alpha'] }, [port.servicePort])
    await expect(port.store({ kind: 'embeddings-clear', vaultId: 'vault_alpha' })).resolves.toMatchObject({ ok: true })
    // The attack: a window writes (or clears) another vault's vectors, or logs usage under it.
    await expect(port.store({ kind: 'embeddings-clear', vaultId: 'vault_beta' })).resolves.toMatchObject({ ok: false, reason: 'scope' })
    await expect(port.store({ kind: 'embeddings-upsert', vaultId: 'vault_beta', model: 'm', rows: [{ kind: 'task', id: 'task_vault_beta', sourceHash: 'x', vectors: [[1]] }] })).resolves.toMatchObject({ ok: false, reason: 'scope' })
    await expect(port.store({ kind: 'log-usage', vaultId: 'vault_beta', record: { id: 'usage_x' } })).resolves.toMatchObject({ ok: false, reason: 'scope' })
    await expect(port.read('objectEmbeddingStats', { model: 'm' }, 'vault_alpha').outcome).resolves.toMatchObject({ ok: true })
    await service.shutdown()
  })

  it('runs the SQL console over the read\'s vaults only (SEC-1): no other vault\'s rows, no schema names, only reporting PRAGMAs, at most the row cap', async () => {
    const { service } = await twoVaults((vaultId) => `task_${vaultId}`)
    const port = windowPort()
    service.handle({ type: 'connect', portId: 'w1', vaultIds: ['vault_alpha'] }, [port.servicePort])
    const consoleRead = async (sql: string) => port.read('sqlConsole', { sql }, 'vault_alpha').outcome
    const values = async (sql: string) => {
      const outcome = await consoleRead(sql)
      if (!outcome.ok) throw new Error(indexReadMessage(outcome.reason))
      return at(outcome.value as Array<{ values: unknown[][]; truncated?: boolean }>, 0)
    }
    // The user's own vault answers as before.
    expect((await values('select id from task order by id')).values).toEqual([['task_vault_alpha']])
    expect((await values('select vault_id, count(*) from tasks group by vault_id')).values).toEqual([['vault_alpha', 1]])
    // The attacks: every table, a schema-qualified name, the FTS internals, the vaults list.
    expect((await values("select count(*) from task where vault_id = 'vault_beta'")).values).toEqual([[0]])
    expect((await values('select vault_id from vaults')).values).toEqual([['vault_alpha']])
    for (const sql of ['select id from main.task', 'select id from "main" . "task"', 'select * from embeddings.object_embeddings', 'select * from dbstat', 'select count(*) from task_fts_data', 'pragma cache_size = 1', 'pragma reverse_unordered_selects = 1', 'pragma busy_timeout', 'select 1; select 2', "attach 'x' as y"]) {
      await expect(consoleRead(sql), sql).resolves.toMatchObject({ ok: false })
    }
    expect((await values('pragma table_info(task)')).values.length).toBeGreaterThan(3)
    // A runaway result is cut at the cap.
    const runaway = await values('with recursive c(x) as (select 1 union all select x + 1 from c) select x from c')
    expect(runaway.values).toHaveLength(1_000)
    expect(runaway.truncated).toBe(true)
    // The scoped copies are gone after each statement.
    expect((await values("select count(*) from sqlite_temp_master")).values).toEqual([[0]])
    await service.shutdown()
  })
})

describe('the vaults table: one folder per vault id', () => {
  it('refuses a second folder while the first still carries the vault id (a copy)', async () => {
    const { root, vaultId, request, service, userData } = await serviceWithVault()
    await request({ type: 'open-vault', vaultId, root })
    const copy = makeVault(folder('poutine-index-copy-'), vaultId)
    await expect(request<OpenVaultResult>({ type: 'open-vault', vaultId, root: copy })).resolves.toEqual({
      ok: false,
      code: 'vault-root-conflict',
      vaultId,
      root: copy,
      existingRoot: root,
      message: expect.stringContaining('is a copy') as string,
    })
    await service.shutdown()
    const conn = openNodeSqliteConnection(join(userData, indexFileName(workspaceIndexSchemaVersion)), { readOnly: true })
    expect(indexedVaultRoots(conn)).toEqual([{ vaultId, root }])
    conn.close()
  })

  it('moves the vault to its new folder when the old one is gone, keeping its rows', async () => {
    const { root, vaultId, request, service } = await serviceWithVault()
    await openBuilt(request, vaultId, root)
    const path = writeVaultObject(root, taskRecordFixture({ id: 'task_moves', name: 'Moves along' }))
    await request({ type: 'apply', vaultId, root, changes: [{ path, status: 'A' }], head: head1, source: 'queue' })
    const moved = `${root}-moved`
    folders.push(moved)
    renameSync(root, moved)
    await expect(request<OpenVaultResult>({ type: 'open-vault', vaultId, root: moved })).resolves.toEqual({ ok: true, vaultId, root: moved, indexedCommit: head1, moved: { from: root } })
    const port = windowPort()
    service.handle({ type: 'connect', portId: 'w1', vaultIds: testVaults }, [port.servicePort])
    await expect(listIds(port, 'task', vaultId)).resolves.toEqual(['task_moves'])
    await service.shutdown()
  })

  it('re-keys the rows of an id the folder no longer carries to its durable id (an unstamped vault stamped): readable at once, the old id retired', async () => {
    const userData = folder('poutine-index-service-')
    const root = folder('poutine-index-vault-')
    const { request, service } = await startTestService(userData)
    const port = windowPort()
    service.handle({ type: 'connect', portId: 'w1', vaultIds: testVaults }, [port.servicePort])
    port.subscribe()
    const pathId = 'vault_pathderived'
    await openBuilt(request, pathId, root, head1)
    const path = writeVaultObject(root, taskRecordFixture({ id: 'task_before_stamp', name: 'Before the stamp' }))
    await request({ type: 'apply', vaultId: pathId, root, changes: [{ path, status: 'A' }], source: 'queue' })
    makeVault(root, 'vault_stamped')
    await expect(request<OpenVaultResult>({ type: 'open-vault', vaultId: 'vault_stamped', root })).resolves.toEqual({ ok: true, vaultId: 'vault_stamped', root, indexedCommit: head1, rekeyed: { from: pathId, indexVersion: 1 }, retired: [pathId] })
    // The durable id answers with the rows the path id held, built (no rebuild); windows refetch it.
    await expect(listIds(port, 'task', 'vault_stamped')).resolves.toEqual(['task_before_stamp'])
    expect(port.received.some((message) => message.type === 'changed' && message.vaultId === 'vault_stamped' && message.changed.some((change) => change.kind === '*'))).toBe(true)
    // A retired id answers no read any more (its rows moved).
    await expect(port.read('listRows', { input: { kind: 'task', page: { limit: 5, offset: 0 } } }, pathId).outcome).resolves.toMatchObject({ ok: false, reason: 'unavailable' })
    expect((await service.stats()).vaults).toEqual([{ vaultId: 'vault_stamped', root, built: true }])
    await service.shutdown()
  })

  it('retires the rows of an id the folder no longer carries when its durable id already holds rows', async () => {
    const userData = folder('poutine-index-service-')
    const root = folder('poutine-index-vault-')
    const { request, service } = await startTestService(userData)
    const port = windowPort()
    service.handle({ type: 'connect', portId: 'w1', vaultIds: testVaults }, [port.servicePort])
    const pathId = 'vault_pathderived'
    await openBuilt(request, pathId, root)
    const path = writeVaultObject(root, taskRecordFixture({ id: 'task_before_stamp', name: 'Before the stamp' }))
    await request({ type: 'apply', vaultId: pathId, root, changes: [{ path, status: 'A' }], source: 'queue' })
    await port.store({ kind: 'embeddings-upsert', vaultId: 'vault_stamped', model: 'm', rows: [{ kind: 'task', id: 'task_before_stamp', sourceHash: 'x', vectors: [[1, 0, 0]] }] })
    makeVault(root, 'vault_stamped')
    await expect(request<OpenVaultResult>({ type: 'open-vault', vaultId: 'vault_stamped', root })).resolves.toEqual({ ok: true, vaultId: 'vault_stamped', root, indexedCommit: null, retired: [pathId] })
    // A retired id answers no read any more (its rows are gone).
    await expect(port.read('listRows', { input: { kind: 'task', page: { limit: 5, offset: 0 } } }, pathId).outcome).resolves.toMatchObject({ ok: false, reason: 'unavailable' })
    expect((await service.stats()).vaults).toEqual([{ vaultId: 'vault_stamped', root, built: false }])
    await service.shutdown()
  })

  it('takes over from a folder that no longer carries the id (it was given its own identity)', async () => {
    const { root, vaultId, request, service } = await serviceWithVault()
    await request({ type: 'open-vault', vaultId, root })
    makeVault(root, 'vault_reidentified')
    const other = makeVault(folder('poutine-index-vault-'), vaultId)
    await expect(request<OpenVaultResult>({ type: 'open-vault', vaultId, root: other })).resolves.toMatchObject({ ok: true, moved: { from: root } })
    await service.shutdown()
  })
})

describe('versioned rebuild (a schema change is a new file)', () => {
  /** An index file of an older schema version, holding one vault. */
  function olderFile(userData: string, vaultId: string, root: string) {
    const path = join(userData, indexFileName(workspaceIndexSchemaVersion - 1))
    const conn = openNodeSqliteConnection(path)
    installPoutineIndexSchema(conn)
    openPoutineIndex(conn, { vaultId, schemaInstalled: true }).indexWorkspace([], [], [taskRecordFixture({ id: 'task_old', name: 'Old file row' })], root)
    conn.exec(`PRAGMA user_version = ${workspaceIndexSchemaVersion - 1}`)
    conn.close()
    return path
  }

  it('reads the old file while the new one is built vault by vault, then switches and deletes the old', async () => {
    const userData = folder('poutine-index-service-')
    const root = makeVault(folder('poutine-index-vault-'), 'vault_alpha')
    const old = olderFile(userData, 'vault_alpha', root)
    writeVaultObject(root, taskRecordFixture({ id: 'task_new', name: 'Rebuilt row' }))
    const { request, service, events } = await startTestService(userData)
    expect(events[0]).toEqual({ type: 'ready', file: join(userData, indexFileName(workspaceIndexSchemaVersion)), readFile: old, pendingVaults: [{ vaultId: 'vault_alpha', root }] })
    const port = windowPort()
    service.handle({ type: 'connect', portId: 'w1', vaultIds: testVaults }, [port.servicePort])
    await expect(listIds(port, 'task', 'vault_alpha')).resolves.toEqual(['task_old'])

    const opened = await request<OpenVaultResult>({ type: 'open-vault', vaultId: 'vault_alpha', root })
    expect(opened).toMatchObject({ ok: true, indexedCommit: null })
    await request({ type: 'rebuild', vaultId: 'vault_alpha', root, head: head1 })
    await service.switched()
    expect(events.some((event) => event.type === 'switched')).toBe(true)
    await expect(listIds(port, 'task', 'vault_alpha')).resolves.toEqual(['task_new'])
    expect(existsSync(old)).toBe(false)
    expect(existsSync(`${old}-wal`)).toBe(false)
    await service.shutdown()
  })

  it('switches once every vault of the old file is built or skipped', async () => {
    const userData = folder('poutine-index-service-')
    const root = makeVault(folder('poutine-index-vault-'), 'vault_alpha')
    const old = olderFile(userData, 'vault_alpha', root)
    const { service, events } = await startTestService(userData)
    expect(events[0]).toMatchObject({ readFile: old })
    service.handle({ type: 'skip-vault', vaultId: 'vault_alpha' })
    await service.switched()
    expect((await service.stats()).readFile).toBe(join(userData, indexFileName(workspaceIndexSchemaVersion)))
    expect(existsSync(old)).toBe(false)
    await service.shutdown()
  })

  it('never writes through a current-version file stamped with another schema: it is built again', async () => {
    const userData = folder('poutine-index-service-')
    const path = join(userData, indexFileName(workspaceIndexSchemaVersion))
    const conn = openNodeSqliteConnection(path)
    conn.exec('CREATE TABLE stray (x); PRAGMA user_version = 3')
    conn.close()
    const { service } = await startTestService(userData)
    const check = openNodeSqliteConnection(path, { readOnly: true })
    expect(Number(check.get('PRAGMA user_version')?.user_version)).toBe(workspaceIndexSchemaVersion)
    expect(check.get("SELECT name FROM sqlite_master WHERE name = 'stray'")).toBeUndefined()
    check.close()
    await service.shutdown()
  })

  it('reads the schema stamp of an index file read-only: the file is not switched to WAL or otherwise written (CH5)', () => {
    const path = join(folder('poutine-index-stamp-'), indexFileName(workspaceIndexSchemaVersion))
    const conn = openNodeSqliteConnection(':memory:')
    conn.exec(`VACUUM INTO '${path.replaceAll("'", "''")}'`)
    conn.close()
    const stamp = openNodeSqliteConnection(path, { readOnly: true })
    expect(String(stamp.get('PRAGMA journal_mode')?.journal_mode)).toBe('delete')
    stamp.close()
    expect(holdsOtherSchema(path, workspaceIndexSchemaVersion)).toBe(false)
    const check = openNodeSqliteConnection(path, { readOnly: true })
    expect(String(check.get('PRAGMA journal_mode')?.journal_mode)).toBe('delete')
    check.close()
  })
})

describe('reads, readiness and the app-local stores', () => {
  it('answers unavailable for a vault until its first build finishes, then tells every window to refetch it', async () => {
    const { root, vaultId, request, service } = await serviceWithVault()
    const port = windowPort()
    service.handle({ type: 'connect', portId: 'w1', vaultIds: testVaults }, [port.servicePort])
    port.subscribe()
    writeVaultObject(root, taskRecordFixture({ id: 'task_built', name: 'Built' }))
    await request({ type: 'open-vault', vaultId, root })
    // Never "no rows": a gate on the answer must not read an unbuilt vault as empty (READ-2).
    await expect(port.read('listRows', { input: { kind: 'task', page: { limit: 5, offset: 0 } } }, vaultId).outcome).resolves.toMatchObject({ ok: false, reason: 'unavailable' })
    await expect(port.read('listRows', { input: { kind: 'task', page: { limit: 5, offset: 0 } } }, [vaultId, 'vault_unknown']).outcome).resolves.toMatchObject({ ok: false, reason: 'unavailable' })
    // Counted per vault the read could not answer for (the e2e's "no unavailable flash" check).
    expect((await service.stats()).unavailableReads).toEqual({ [vaultId]: 2, vault_unknown: 1 })
    await request({ type: 'rebuild', vaultId, root, head: null })
    await expect(listIds(port, 'task', vaultId)).resolves.toEqual(['task_built'])
    expect(port.received.filter((message) => message.type === 'changed')).toEqual([{ type: 'changed', vaultId, indexVersion: 1, changed: [{ kind: '*' }], source: 'rebuild' }])
    // A second rebuild that changes no row still refetches: a failed read must not stay failed.
    port.received.length = 0
    await request({ type: 'rebuild', vaultId, root, head: null })
    expect(port.received.filter((message) => message.type === 'changed')).toEqual([{ type: 'changed', vaultId, indexVersion: 1, changed: [{ kind: '*' }], source: 'rebuild' }])
    await service.shutdown()
  })

  it('reports a task status a batch changed, before and after, with its broadcast', async () => {
    const { root, vaultId, request, service, events } = await serviceWithVault()
    await openBuilt(request, vaultId, root)
    const path = writeVaultObject(root, taskRecordFixture({ id: 'task_flip', name: 'Flip', status: 'open' }))
    const created = await request<IndexWriteResult>({ type: 'apply', vaultId, root, changes: [{ path, status: 'A' }], source: 'queue' })
    // A new task had no status before: no transition.
    expect(created.transitions).toEqual([])
    writeVaultObject(root, taskRecordFixture({ id: 'task_flip', name: 'Flip', status: 'done', updatedAt: '2026-08-01T00:00:00.000Z' }))
    const done = await request<IndexWriteResult>({ type: 'apply', vaultId, root, changes: [{ path, status: 'M' }], source: 'sync' })
    expect(done.transitions).toEqual([{ kind: 'task', id: 'task_flip', field: 'status', before: 'open', after: 'done' }])
    expect(events.filter((event): event is { type: 'changed' } & IndexChangedEvent => event.type === 'changed').at(-1)).toMatchObject({ source: 'sync', transitions: done.transitions })
    await service.shutdown()
  })

  it('keeps usage and embeddings in app-local stores beside the index, and searches the vectors where they are', async () => {
    const userData = folder('poutine-index-service-')
    const oldUsage = Buffer.from('usage-history-left-unread\n')
    writeFileSync(join(userData, 'usage.sqlite'), oldUsage)
    const vaultId = 'vault_alpha'
    const root = makeVault(folder('poutine-index-vault-'), vaultId)
    const { request, service } = await startTestService(userData)
    await openBuilt(request, vaultId, root)
    const path = writeVaultObject(root, noteRecordFixture({ id: 'note_vector', body: 'Vectors stay in the service' }))
    await request({ type: 'apply', vaultId, root, changes: [{ path, status: 'A' }], source: 'queue' })
    const port = windowPort()
    service.handle({ type: 'connect', portId: 'w1', vaultIds: testVaults }, [port.servicePort])
    port.subscribe()
    const pending = await port.read('pendingEmbeddingTargets', { model: 'm' }, vaultId).outcome
    expect(pending).toMatchObject({ ok: true })
    const targets = (pending as { value: Array<{ kind: string; id: string; sourceHash: string }> }).value
    expect(targets.map((target) => target.id)).toContain('note_vector')
    await port.store({ kind: 'embeddings-upsert', vaultId, model: 'm', rows: targets.map((target) => ({ kind: target.kind, id: target.id, sourceHash: target.sourceHash, vectors: [[1, 0, 0]] })) })
    await port.store({ kind: 'log-usage', vaultId, record: { id: 'usage_1', provider: 'ollama', model: 'm', inputTokens: 1, outputTokens: 2, latencyMs: 3, prompt: 'p', response: 'r', status: 'ok', createdAt: '2026-08-01T00:00:00.000Z' } })
    await expect(port.read('objectEmbeddingStats', { model: 'm' }, vaultId).outcome).resolves.toMatchObject({ ok: true, value: { embedded: targets.length, pending: 0 } })
    const hits = await port.read('semanticSearchRows', { model: 'm', queryVector: [1, 0, 0] }, vaultId).outcome
    expect(hits).toMatchObject({ ok: true })
    expect((hits as { value: Array<{ id: string }> }).value.map((hit) => hit.id)).toContain('note_vector')
    expect(port.received.some((message) => message.type === 'changed' && message.changed.some((change) => change.kind === 'embedding'))).toBe(true)
    await service.shutdown()
    // Not in the index file: an index rebuild (a new versioned file) keeps them.
    const indexFile = openNodeSqliteConnection(join(userData, indexFileName(workspaceIndexSchemaVersion)), { readOnly: true })
    expect(indexFile.get("SELECT name FROM sqlite_master WHERE name IN ('usage_logs', 'object_embeddings')")).toBeUndefined()
    indexFile.close()
    const usage = openNodeSqliteConnection(join(userData, usageFileName(usageStoreSchemaVersion)), { readOnly: true })
    expect(Number(Object.values(usage.get('pragma user_version') ?? {})[0])).toBe(usageStoreSchemaVersion)
    expect(Number(usage.get('SELECT count(*) AS n FROM usage_logs')?.n)).toBe(1)
    usage.close()
    const left = readFileSync(join(userData, 'usage.sqlite'))
    expect(statSync(join(userData, 'usage.sqlite')).size).toBe(oldUsage.length)
    expect(createHash('sha256').update(left).digest('hex')).toBe(createHash('sha256').update(oldUsage).digest('hex'))
    const embeddings = openNodeSqliteConnection(join(userData, 'embeddings.sqlite'), { readOnly: true })
    expect(embeddings.get('SELECT vault_id FROM object_embeddings')).toEqual({ vault_id: vaultId })
    embeddings.close()
  })
})

describe('compact payloads', () => {
  it('packs a page of same-shaped rows as columns and rows, and restores it exactly', () => {
    const rows = Array.from({ length: 20 }, (_, index) => ({ id: `task_${index}`, title: `Task ${index}`, project: index % 2 ? { id: 'project_a', exists: true } : undefined, tags: ['a'] }))
    const value = { rows, totalCount: 20, page: { limit: 50, offset: 0 } }
    const packed = packIndexValue(value) as { rows: { columns: string[]; rows: unknown[][] } }
    expect(packed.rows.columns).toEqual(['id', 'title', 'project', 'tags'])
    expect(packed.rows.rows).toHaveLength(20)
    expect(unpackIndexValue(structuredClone(packed))).toEqual(value)
    // Short or mixed-shape arrays stay as they are.
    expect(packIndexValue([{ a: 1 }, { b: 2 }])).toEqual([{ a: 1 }, { b: 2 }])
  })
})

describe('catch-up state', () => {
  it('reports the commit a vault is indexed up to when it opens', async () => {
    const { root, vaultId, request, service, userData } = await serviceWithVault()
    await request({ type: 'open-vault', vaultId, root })
    await request({ type: 'rebuild', vaultId, root, head: head1 })
    await service.shutdown()
    const conn = openNodeSqliteConnection(join(userData, indexFileName(workspaceIndexSchemaVersion)))
    expect(indexedVaultCommit(openPoutineIndex(conn, { vaultId, schemaInstalled: true }))).toBe(head1)
    conn.close()
    const again = await startTestService(userData)
    await expect(again.request<OpenVaultResult>({ type: 'open-vault', vaultId, root })).resolves.toMatchObject({ ok: true, indexedCommit: head1 })
    await again.service.shutdown()
  })
})
