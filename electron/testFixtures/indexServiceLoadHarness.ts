import { readFileSync, statSync } from 'node:fs'
import { build } from 'esbuild'
import { join, resolve } from 'node:path'
import { MessageChannel, Worker, type MessagePort } from 'node:worker_threads'
import { openNodeSqliteConnection } from '../../src/services/readModel/nodeSqliteConnection'
import { installPoutineIndexSchema, openPoutineIndex, workspaceIndexSchemaVersion } from '../../src/services/sqliteIndex'
import { markVaultBuilt } from '../../src/services/readModel/deviceIndexState'
import { noteRecordFixture, projectRecordFixture, taskRecordFixture } from '../../src/test/recordFixtures'
import { makeVault, tempFolder, writeVaultObject } from './indexServiceFixtures'
import { startIndexService, type IndexService, type IndexServiceOptions, type ServicePort } from '../indexService/indexService'
import { indexFileName, unpackIndexValue, type IndexPortMessage, type IndexReadOutcome, type IndexServiceEvent } from '../../src/services/deviceIndex/protocol'
import { indexReadMessage } from '../../src/services/readModel/client/indexWireProtocol'
import type { WorkerEndpoint } from '../indexService/workers'

/**
 * The index service on REAL worker threads (the thread entries bundled the way the app ships
 * them, one writer and three readers each with its own node:sqlite connection), read through a
 * real MessagePort. Shared by the load test (electron/indexService/indexService.load.test.ts,
 * counted and bounded results) and the real-time bench (tests/perf/indexService.perf.test.ts,
 * the performance targets).
 */

const repoRoot = resolve(__dirname, '..', '..')
export const loadVaultId = 'vault_load'
const words = ['harbor', 'lantern', 'meadow', 'quartz', 'ember', 'willow', 'cobalt', 'ridge']

/** Bundles the two thread entries into `bundleDir` the way the app build does. */
async function bundleWorkers(bundleDir: string) {
  await build({
    entryPoints: {
      indexWriterWorker: join(repoRoot, 'electron/indexService/writerWorker.ts'),
      indexReaderWorker: join(repoRoot, 'electron/indexService/readerWorker.ts'),
    },
    outdir: bundleDir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    logLevel: 'error',
    define: { 'import.meta.env': '{"DEV":false,"PROD":true,"MODE":"production"}' },
    banner: { js: "import { createRequire as __poutineCreateRequire } from 'node:module'; const require = __poutineCreateRequire(import.meta.url);" },
    plugins: [{
      name: 'url-imports',
      setup(builder) {
        builder.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: 'url-stub' }))
        builder.onLoad({ filter: /.*/, namespace: 'url-stub' }, () => ({ contents: 'export default ""', loader: 'js' }))
        builder.onResolve({ filter: /\?raw$/ }, (args) => ({ path: resolve(args.resolveDir, args.path.slice(0, -4)), namespace: 'raw-text' }))
        builder.onLoad({ filter: /.*/, namespace: 'raw-text' }, (args) => ({ contents: readFileSync(args.path, 'utf8'), loader: 'text' }))
      },
    }],
  })
}

/** The threads bundled into a temp folder: `startThread('indexWriterWorker.mjs')` starts one. */
export async function bundledThreads() {
  const bundleDir = tempFolder('poutine-index-threads-')
  await bundleWorkers(bundleDir)
  return {
    bundleDir,
    startThread: (file: string, workerData?: { rebuildChunkSize?: number }): WorkerEndpoint => new Worker(join(bundleDir, file), { workerData }) as unknown as WorkerEndpoint,
  }
}

/** A window's MessagePort pair (node's MessageChannel: the same structured-clone transport). */
export function messagePortClient(scope = loadVaultId) {
  const channel = new MessageChannel()
  const servicePort: ServicePort = {
    postMessage: (message) => channel.port1.postMessage(message),
    onMessage: (listener) => { channel.port1.on('message', listener) },
    close: () => channel.port1.close(),
  }
  const client: MessagePort = channel.port2
  const waiting = new Map<number, (outcome: IndexReadOutcome) => void>()
  let nextId = 1
  client.on('message', (message: IndexPortMessage) => {
    if (message.type !== 'result') return
    waiting.get(message.id)?.(message.ok ? { ok: true, value: unpackIndexValue(message.value) } : { ok: false, reason: message.reason })
    waiting.delete(message.id)
  })
  return {
    servicePort,
    read(op: string, args: unknown) {
      const id = nextId++
      return new Promise<IndexReadOutcome>((resolveRead) => {
        waiting.set(id, resolveRead)
        client.postMessage({ type: 'read', id, op, args, scope })
      })
    },
    close() { client.close() },
  }
}

export function walBytes(file: string) {
  try {
    return statSync(`${file}-wal`).size
  } catch {
    // best-effort: a WAL file that cannot be stated has size zero
    return 0
  }
}

export function taskFixture(index: number, extra: NonNullable<Parameters<typeof taskRecordFixture>[0]> = {}) {
  return taskRecordFixture({ id: `task_${String(index).padStart(5, '0')}`, name: `Task ${words[index % 8]} ${words[(index * 3) % 8]} ${index}`, projectId: `project_${index % 20}`, updatedAt: `2026-0${1 + (index % 9)}-1${index % 9}T10:00:00.000Z`, ...extra })
}

/** 20 projects, `tasks` tasks and `notes` notes with a 60-word body. */
function seededObjects(tasks: number, notes: number) {
  return [
    ...Array.from({ length: 20 }, (_, index) => projectRecordFixture({ id: `project_${index}`, name: `Project ${words[index % 8]} ${index}` })),
    ...Array.from({ length: tasks }, (_, index) => taskFixture(index)),
    ...Array.from({ length: notes }, (_, index) => noteRecordFixture({ id: `note_${String(index).padStart(5, '0')}`, body: `${words[index % 8]} note ${index}\n${Array.from({ length: 60 }, (_, word) => words[(index + word) % 8]).join(' ')}` })),
  ]
}

/** A vault whose objects exist only as files (a rebuild reads, parses and writes every one); returns its object count. */
export function writeSeededVault(root: string, tasks: number, notes: number) {
  const objects = seededObjects(tasks, notes)
  for (const object of objects) writeVaultObject(root, object)
  return objects.length
}

/**
 * A running service on the bundled threads over a seeded, built index (written directly before
 * the service opens it) of 20 projects, `tasks` tasks and `notes` notes, with `loadVaultId` open.
 * `request` sends a command and resolves with its reply's value.
 */
export async function startLoadService(workDir: string, threads: Awaited<ReturnType<typeof bundledThreads>>, options: { tasks: number; notes: number; rebuildChunkSize?: number } & Partial<IndexServiceOptions>) {
  const { tasks, notes, rebuildChunkSize, ...serviceOptions } = options
  const root = makeVault(join(workDir, 'vault'), loadVaultId)
  const folder = tempFolder('poutine-index-userdata-')
  const file = join(folder, indexFileName(workspaceIndexSchemaVersion))
  const seedStarted = performance.now()
  const conn = openNodeSqliteConnection(file)
  installPoutineIndexSchema(conn)
  openPoutineIndex(conn, { vaultId: loadVaultId, schemaInstalled: true }).indexWorkspace([], [], seededObjects(tasks, notes), root)
  // Built: the service serves its reads from the start.
  markVaultBuilt({ conn, vaultId: loadVaultId })
  conn.close()
  const seed = { ms: Math.round(performance.now() - seedStarted), tasks, notes, dbBytes: statSync(file).size }
  const events: IndexServiceEvent[] = []
  const replyWaiters = new Map<number, (event: IndexServiceEvent) => void>()
  const post = (event: IndexServiceEvent) => {
    events.push(event)
    if (event.type !== 'reply') return
    replyWaiters.get(event.requestId)?.(event)
    replyWaiters.delete(event.requestId)
  }
  const service: IndexService = await startIndexService({ folder, spawnWriter: () => threads.startThread('indexWriterWorker.mjs', { rebuildChunkSize }), spawnReader: () => threads.startThread('indexReaderWorker.mjs'), post, ...serviceOptions })
  let nextRequestId = 1
  function request<T>(command: Record<string, unknown>): Promise<T> {
    const requestId = nextRequestId++
    return new Promise<T>((resolveRequest, reject) => {
      replyWaiters.set(requestId, (reply) => {
        if (reply.type !== 'reply') return
        if (reply.ok) resolveRequest(reply.value as T)
        else reject(new Error(indexReadMessage(reply.reason)))
      })
      service.handle({ ...command, requestId } as never)
    })
  }
  await request({ type: 'open-vault', vaultId: loadVaultId, root })
  return { service, request, file, folder, root, seed }
}
