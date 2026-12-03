import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeFolder, tempFolder } from '../../../electron/testFixtures/indexServiceFixtures'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { objectKindForId } from '../../domain/objectKindConfig'
import { serializeWorkspaceObject } from '../../domain/objectYaml'
import type { WorkspaceObject } from '../../domain/types'
import { noteRecordFixture, personRecordFixture, projectRecordFixture, sourceRecordFixture, taskRecordFixture } from '../../test/recordFixtures'
import { serializeVaultChat } from '../chatVault'
import { unpackIndexValue } from '../readModel/client/wireValues'
import { workspaceIndexSchemaVersion } from '../sqliteIndex'
import { nodeDeviceIndexPlatform } from './nodePlatform'
import { indexFileName, type WorkerReply } from './protocol'
import { indexReadMessage } from '../readModel/client/indexWireProtocol'
import { createReaderHandler, createWriterHandler } from './workerHandlers'

// The device index's shared contract (shared/contracts/device-index/cases.json): vault files,
// writer commands and read-model reads with their expected answers. This test runs every case
// on node:sqlite through the shared handlers (the desktop service's threads); the Swift
// `DeviceIndexContractSuite` (swift/PoutineIndexCore) runs the same cases through the iOS
// owner's JavaScriptCore contexts over native SQLite. `POUTINE_UPDATE_DEVICE_INDEX_CONTRACT=1`
// rewrites the file from the cases below (review the diff).

type ContractStep =
  | { write: Record<string, string> }
  | { remove: string[] }
  | { writer: Record<string, unknown>; expect: unknown }
  | { read: { op: string; args: unknown; scope?: string | string[] }; expect: unknown }

type ContractCase = { name: string; files: Record<string, string>; steps: ContractStep[] }

const casesPath = join(process.cwd(), 'shared/contracts/device-index/cases.json')
const head = (letter: string) => letter.repeat(40)

function settings(vaultId: string) {
  return `format: poutine.settings.v1\nvaultId: ${vaultId}\ncreatedAt: "2026-09-01T00:00:00.000Z"\nname: Contract\nsystemPrompt: ""\n`
}

function objectFile(object: WorkspaceObject): [string, string] {
  const kind = objectKindForId(object.id)
  if (!kind) throw new Error(`No kind for ${object.id}.`)
  return [vaultPathForObject(kind, object.id), serializeWorkspaceObject(kind, object, { preserveUnknownFrom: null })]
}

function files(objects: WorkspaceObject[], extra: Record<string, string> = {}) {
  return Object.fromEntries([...objects.map(objectFile), ...Object.entries(extra)])
}

const chatFile = serializeVaultChat({
  format: 'poutine.chat.v1',
  id: 'chat_260614_150000_0a0a',
  title: 'Harbor chat',
  createdAt: '2026-06-14T15:00:00.000Z',
  updatedAt: '2026-06-14T15:05:00.000Z',
  currentMessageId: 'msg_00000001',
  messages: [{ id: 'msg_00000001', role: 'user', content: [{ type: 'text', text: 'Where is the harbor plan?' }], createdAt: '2026-06-14T15:00:00.000Z', parent_message_id: null, status: { type: 'complete', reason: 'stop' } }],
} as never)

const tasks = Array.from({ length: 24 }, (_, index) => taskRecordFixture({
  id: `task_c${String(index).padStart(2, '0')}`,
  name: index % 3 === 0 ? `Harbor task ${index}` : `Plain task ${index}`,
  status: index % 4 === 0 ? 'done' : 'open',
  projectId: index % 2 === 0 ? 'project_harbor' : '',
  updatedAt: `2026-10-${String(1 + index).padStart(2, '0')}T08:00:00.000Z`,
}))

const reads = (label: string): ContractStep[] => [
  { read: { op: 'listRows', args: { input: { kind: 'task', page: { limit: 20, offset: 0 } } } }, expect: label },
  { read: { op: 'listRows', args: { input: { kind: 'task', search: 'harbor', page: { limit: 50, offset: 0 } } } }, expect: label },
  { read: { op: 'listRows', args: { input: { kind: 'task', filters: { status: 'done' }, page: { limit: 50, offset: 0 } } } }, expect: label },
  { read: { op: 'listRows', args: { input: { kind: 'note', page: { limit: 20, offset: 0 } } } }, expect: label },
  { read: { op: 'listRows', args: { input: { kind: 'chat', page: { limit: 20, offset: 0 } } } }, expect: label },
  { read: { op: 'globalSearchRows', args: { query: 'harbor', options: { limit: 20 } } }, expect: label },
  { read: { op: 'objectReferrers', args: { ids: ['project_harbor'] } }, expect: label },
  { read: { op: 'objectIdsWithTitle', args: { kind: 'project', title: 'harbor PROJECT' } }, expect: label },
  { read: { op: 'indexTableCounts', args: {} }, expect: label },
  { read: { op: 'persistedObjectIds', args: {} }, expect: label },
  { read: { op: 'indexedVaultCommit', args: {} }, expect: label },
]

/** The cases, with `expect` placeholders the update run fills in. */
function contractCases(): ContractCase[] {
  return [
    {
      name: 'builds a vault, then indexes a queue write, a delete and the commits that follow',
      files: files([
        ...tasks,
        noteRecordFixture({ id: 'note_harbor', body: 'Harbor notes about [[project_harbor]]', updatedAt: '2026-10-02T08:00:00.000Z' }),
        noteRecordFixture({ id: 'note_plain', body: 'Plain notes', updatedAt: '2026-10-03T08:00:00.000Z' }),
        projectRecordFixture({ id: 'project_harbor', name: 'Harbor project' }),
        personRecordFixture({ id: 'person_riley' }),
      ], { 'settings/settings.yaml': settings('vault_contract'), 'chat/chat_260614_150000_0a0a.json': chatFile, 'assets/photo.png': 'not indexed' }),
      steps: [
        { writer: { type: 'open-vault', vaultId: 'vault_contract', root: '$ROOT' }, expect: null },
        { writer: { type: 'rebuild', vaultId: 'vault_contract', root: '$ROOT', head: head('a') }, expect: null },
        ...reads('after rebuild'),
        { write: Object.fromEntries([objectFile(taskRecordFixture({ ...tasks[1], status: 'done', updatedAt: '2026-10-28T08:00:00.000Z' })), objectFile(taskRecordFixture({ id: 'task_new', name: 'New harbor task', updatedAt: '2026-10-29T08:00:00.000Z' }))]) },
        { writer: { type: 'apply', vaultId: 'vault_contract', root: '$ROOT', changes: [{ path: 'task/task_c01.toml', status: 'M' }, { path: 'task/task_new.toml', status: 'A' }], source: 'queue' }, expect: null },
        { remove: ['task/task_c02.toml'] },
        { writer: { type: 'apply', vaultId: 'vault_contract', root: '$ROOT', changes: [{ path: 'task/task_c02.toml', status: 'D' }], source: 'sync' }, expect: null },
        // A snapshot commit (STORE-11): it holds the queue's and the sync's paths, read already, and
        // an edit another app made, which the commit's batch reads before it records the commit.
        { write: Object.fromEntries([objectFile(taskRecordFixture({ ...tasks[3], name: 'Harbor task 3, edited elsewhere', updatedAt: '2026-10-30T08:00:00.000Z' }))]) },
        { writer: { type: 'committed', vaultId: 'vault_contract', root: '$ROOT', from: head('a'), head: head('b'), changes: [{ path: 'task/task_c01.toml', status: 'M' }, { path: 'task/task_new.toml', status: 'A' }, { path: 'task/task_c02.toml', status: 'D' }, { path: 'task/task_c03.toml', status: 'M' }], pending: [] }, expect: null },
        // A normal save's commit: its one path was read by the queue's batch, so no batch runs.
        { write: Object.fromEntries([objectFile(taskRecordFixture({ id: 'task_new', name: 'New harbor task, saved again', updatedAt: '2026-10-31T08:00:00.000Z' }))]) },
        { writer: { type: 'apply', vaultId: 'vault_contract', root: '$ROOT', changes: [{ path: 'task/task_new.toml', status: 'M' }], source: 'queue' }, expect: null },
        { writer: { type: 'committed', vaultId: 'vault_contract', root: '$ROOT', from: head('b'), head: head('c'), changes: [{ path: 'task/task_new.toml', status: 'M' }], pending: [] }, expect: null },
        // From a commit the vault is not recorded at: nothing is read or recorded.
        { writer: { type: 'committed', vaultId: 'vault_contract', root: '$ROOT', from: head('f'), head: head('d'), changes: [{ path: 'task/task_c04.toml', status: 'M' }], pending: [] }, expect: null },
        ...reads('after writes'),
        { writer: { type: 'vaults' }, expect: null },
      ],
    },
    {
      name: 'indexes a vault from one folder: a copy is refused, a moved vault is taken over',
      files: files([taskRecordFixture({ id: 'task_moved', name: 'Moved task' })], { 'settings/settings.yaml': settings('vault_moving') }),
      steps: [
        { writer: { type: 'open-vault', vaultId: 'vault_moving', root: '$ROOT' }, expect: null },
        { writer: { type: 'rebuild', vaultId: 'vault_moving', root: '$ROOT', head: null }, expect: null },
        { writer: { type: 'open-vault', vaultId: 'vault_moving', root: '$COPY' }, expect: null },
        { write: { 'settings/settings.yaml': settings('vault_other') } },
        { writer: { type: 'open-vault', vaultId: 'vault_moving', root: '$COPY' }, expect: null },
        { writer: { type: 'vaults' }, expect: null },
        { read: { op: 'listRows', args: { input: { kind: 'task', page: { limit: 20, offset: 0 } } } }, expect: null },
      ],
    },
    {
      // `vault_first` stands for the folder's path-derived id (the folder carries no vaultId
      // until it is stamped): a first launch builds once, and the stamp re-keys that build.
      name: 'stamps an unstamped vault with its durable id: its rows are re-keyed, not rebuilt',
      files: files([
        projectRecordFixture({ id: 'project_key', name: 'Keyed project' }),
        taskRecordFixture({ id: 'task_k1', name: 'Keyed harbor task', projectId: 'project_key' }),
        taskRecordFixture({ id: 'task_k2', name: 'Plain keyed task' }),
        personRecordFixture({ id: 'person_kim', emails: ['kim@example.test'], primaryEmail: 'kim@example.test' }),
        // An fts-only field: the source's FTS table holds vault_id itself (standalone FTS).
        sourceRecordFixture({ id: 'source_key', name: 'Keyed source', readableText: 'Readable harbor text' }),
      ], { 'settings/settings.yaml': 'format: poutine.settings.v1\nname: Contract\nsystemPrompt: ""\n' }),
      steps: [
        { writer: { type: 'open-vault', vaultId: 'vault_first', root: '$ROOT' }, expect: null },
        { writer: { type: 'rebuild', vaultId: 'vault_first', root: '$ROOT', head: head('a') }, expect: null },
        { writer: { type: 'store', command: { kind: 'embeddings-upsert', vaultId: 'vault_first', model: 'm', rows: [{ kind: 'task', id: 'task_k1', sourceHash: 'h', vectors: [[1, 0, 0]] }] } }, expect: null },
        ...stampReads('vault_first'),
        { write: { 'settings/settings.yaml': settings('vault_durable') } },
        { writer: { type: 'open-vault', vaultId: 'vault_durable', root: '$ROOT' }, expect: null },
        { writer: { type: 'vaults' }, expect: null },
        ...stampReads('vault_durable'),
        ...stampReads('vault_first'),
        { read: { op: 'sqlConsole', args: { sql: "SELECT 'task' AS tbl, vault_id, count(*) AS n FROM task GROUP BY vault_id UNION ALL SELECT 'source_fts', vault_id, count(*) FROM source_fts GROUP BY vault_id UNION ALL SELECT 'index_state', vault_id, count(*) FROM index_state GROUP BY vault_id UNION ALL SELECT 'object_embeddings', vault_id, count(*) FROM object_embeddings GROUP BY vault_id ORDER BY 1, 2" }, scope: 'vault_durable' }, expect: null },
        { read: { op: 'sqlConsole', args: { sql: 'PRAGMA integrity_check' }, scope: 'vault_durable' }, expect: null },
        // The catch-up that follows: only the real change is indexed.
        { write: Object.fromEntries([objectFile(taskRecordFixture({ id: 'task_k2', name: 'Plain keyed task, edited', updatedAt: '2026-10-20T08:00:00.000Z' }))]) },
        { writer: { type: 'apply', vaultId: 'vault_durable', root: '$ROOT', changes: [{ path: 'settings/settings.yaml', status: 'M' }, { path: 'task/task_k2.toml', status: 'M' }], head: head('b'), source: 'catch-up' }, expect: null },
      ],
    },
  ]
}

/** What a window reads of a vault around its stamp, scoped to `vaultId`. */
function stampReads(vaultId: string): ContractStep[] {
  return [
    { read: { op: 'listRows', args: { input: { kind: 'task', page: { limit: 20, offset: 0 } } }, scope: vaultId }, expect: null },
    { read: { op: 'listRows', args: { input: { kind: 'source', search: 'readable harbor', page: { limit: 20, offset: 0 } } }, scope: vaultId }, expect: null },
    { read: { op: 'globalSearchRows', args: { query: 'harbor', options: { limit: 20 } }, scope: vaultId }, expect: null },
    { read: { op: 'objectReferrers', args: { ids: ['project_key'] }, scope: vaultId }, expect: null },
    { read: { op: 'personIdsForEmail', args: { email: 'kim@example.test' }, scope: vaultId }, expect: null },
    { read: { op: 'objectEmbeddingStats', args: { model: 'm' }, scope: vaultId }, expect: null },
    { read: { op: 'indexedVaultCommit', args: {}, scope: vaultId }, expect: null },
  ]
}

/** A count object gains a new kind at 0. That is the same answer as a case that does not name the key. */
function withoutZeroKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutZeroKeys)
  if (!value || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry === 0) continue
    out[key] = withoutZeroKeys(entry)
  }
  return out
}

/** Values that depend on the run, not the index: timings and the temporary root. */
function normalizeContractValue(value: unknown, root: string, copy: string): unknown {
  return JSON.parse(JSON.stringify(value === undefined ? null : value, (key, entry: unknown) => {
    // Timings and WAL frame counts depend on the run and the SQLite build, not the index.
    if (key === 'durationMs' || key === 'walFrames') return undefined
    if (typeof entry === 'string' && (entry.includes(root) || entry.includes(copy))) return entry.split(root).join('$ROOT').split(copy).join('$COPY')
    return entry
  })) as unknown
}

function rooted(value: unknown, root: string, copy: string): unknown {
  const jsonText = (path: string) => JSON.stringify(path).slice(1, -1)
  return JSON.parse(JSON.stringify(value).split('$ROOT').join(jsonText(root)).split('$COPY').join(jsonText(copy))) as unknown
}

/** Runs one case on node:sqlite; the answers of its `writer` and `read` steps in order. */
function runCase(testCase: ContractCase, folder: string): unknown[] {
  const root = join(folder, 'vault')
  const copy = join(folder, 'copy')
  for (const target of [root, copy]) {
    for (const [path, text] of Object.entries(testCase.files)) {
      mkdirSync(dirname(join(target, path)), { recursive: true })
      writeFileSync(join(target, path), text)
    }
  }
  const indexFile = join(folder, 'index', indexFileName(workspaceIndexSchemaVersion))
  mkdirSync(dirname(indexFile), { recursive: true })
  const writer = createWriterHandler(nodeDeviceIndexPlatform)
  const reader = createReaderHandler(nodeDeviceIndexPlatform)
  let jobId = 1
  const unwrap = (reply: WorkerReply) => {
    if (!reply.ok) throw new Error(indexReadMessage(reply.reason))
    return reply.value
  }
  unwrap(writer({ jobId: jobId++, command: { type: 'open', path: indexFile } }))
  unwrap(reader({ type: 'open', jobId: jobId++, path: indexFile }))
  const answers: unknown[] = []
  for (const step of testCase.steps) {
    if ('write' in step) {
      for (const [path, text] of Object.entries(step.write)) writeFileSync(join(root, path), text)
    } else if ('remove' in step) {
      for (const path of step.remove) rmSync(join(root, path))
    } else if ('writer' in step) {
      answers.push(normalizeContractValue(unwrap(writer({ jobId: jobId++, command: rooted(step.writer, root, copy) as never })), root, copy))
    } else {
      const outcome = unwrap(reader({ type: 'read', jobId: jobId++, op: step.read.op, args: step.read.args, scope: step.read.scope ?? (testCase.name.startsWith('builds') ? 'vault_contract' : 'vault_moving') })) as { ok: boolean; value?: unknown; error?: unknown }
      answers.push(normalizeContractValue(outcome.ok ? { ok: true, value: unpackIndexValue(outcome.value) } : outcome, root, copy))
    }
  }
  writer({ jobId: jobId++, command: { type: 'close' } })
  reader({ type: 'close', jobId })
  return answers
}

const folders: string[] = []
afterEach(() => {
  for (const path of folders.splice(0)) removeFolder(path)
})

describe('device index shared contract (node:sqlite)', () => {
  it('answers every case as shared/contracts/device-index/cases.json records', () => {
    const update = process.env.POUTINE_UPDATE_DEVICE_INDEX_CONTRACT === '1'
    const recorded = update ? null : JSON.parse(readFileSync(casesPath, 'utf8')) as { cases: ContractCase[] }
    const cases = recorded?.cases ?? contractCases()
    for (const testCase of cases) {
      const folder = tempFolder('poutine-index-contract-')
      folders.push(folder)
      const answers = runCase(testCase, folder)
      let answer = 0
      for (const step of testCase.steps) {
        if (!('writer' in step) && !('read' in step)) continue
        if (update) step.expect = answers[answer]
        else expect(withoutZeroKeys(answers[answer]), `${testCase.name}: step ${answer} ${JSON.stringify('read' in step ? step.read : step.writer)}`).toEqual(withoutZeroKeys(step.expect))
        answer += 1
      }
    }
    if (update) {
      mkdirSync(dirname(casesPath), { recursive: true })
      writeFileSync(casesPath, `${JSON.stringify({
        description: 'The device index contract (READ-6): vault files, writer commands (src/services/deviceIndex/workerHandlers.ts) and read-model reads (src/services/readModel/client/ops.ts) with their answers. Run on node:sqlite by src/services/deviceIndex/deviceIndexContract.test.ts and through JavaScriptCore over native SQLite by swift/PoutineIndexCore/Tests/PoutineIndexEngineTests/DeviceIndexContractTests.swift. $ROOT is the vault folder; $COPY a sibling folder holding the same files; durationMs and walFrames are left out. Regenerate with POUTINE_UPDATE_DEVICE_INDEX_CONTRACT=1 npx vitest run src/services/deviceIndex/deviceIndexContract.test.ts.',
        cases,
      }, null, 2)}\n`)
    }
  })
})
