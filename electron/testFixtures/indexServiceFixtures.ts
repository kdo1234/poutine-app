import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { vaultPathForObject } from '../../src/domain/objectSchemas'
import { serializeWorkspaceObject } from '../../src/domain/objectYaml'
import { objectKindForId } from '../../src/domain/objectKindConfig'
import type { WorkspaceObject } from '../../src/domain/types'
import { FsError, removeTreeSync, writeFileAtomicSync } from '../atomicWrite'
import { startIndexService, type IndexService, type IndexServiceOptions, type ServicePort } from '../indexService/indexService'
import { unpackIndexValue, type IndexPortMessage, type IndexReadOutcome, type IndexScope, type IndexServiceCommand, type IndexServiceEvent, type IndexServiceStart, type IndexStoreCommand } from '../../src/services/deviceIndex/protocol'
import { indexReadMessage } from '../../src/services/readModel/client/indexWireProtocol'
import type { UtilityProcessLike } from '../indexServiceHost'
import { inProcessWorker, type WorkerEndpoint } from '../indexService/workers'
import { nodeDeviceIndexPlatform } from '../../src/services/deviceIndex/nodePlatform'
import { createReaderHandler, createWriterHandler } from '../../src/services/deviceIndex/workerHandlers'
import type { IndexWriterOptions } from '../../src/services/deviceIndex/indexWriter'

/** Test fixtures for the device index service (electron/indexService/): vault folders, an in-process service, a window's port. */

export function tempFolder(prefix: string) {
  return mkdtempSync(join(tmpdir(), prefix))
}

const folderLockCodes = new Set(['EPERM', 'EBUSY', 'EACCES'])

function pauseMs(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** Windows keeps a sqlite file locked for a moment after its last handle closes. */
export function removeFolder(path: string, attempts = 20) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      removeTreeSync(path)
      return
    } catch (error) {
      const code = error instanceof FsError ? error.code : ''
      if (!folderLockCodes.has(code) || attempt === attempts - 1) throw error
      pauseMs(50)
    }
  }
}

const liveIndexServices: Array<Promise<IndexService>> = []

/** Stops index services this fixture started in-process, so Windows can delete their files. */
export async function stopInProcessIndexServices() {
  const pending = liveIndexServices.splice(0)
  const started = await Promise.all(pending)
  // best-effort: a service that already stopped still releases its folder
  await Promise.all(started.map((service) => service.shutdown().catch(() => undefined)))
}

/** A vault folder stamped with `vaultId` (settings/settings.yaml). */
export function makeVault(root: string, vaultId: string) {
  mkdirSync(join(root, 'settings'), { recursive: true })
  writeFileAtomicSync(join(root, 'settings', 'settings.yaml'), `format: poutine.settings.v1\nvaultId: ${vaultId}\ncreatedAt: "2026-09-01T00:00:00.000Z"\nname: Test\nsystemPrompt: ""\n`)
  return root
}

/** Writes `object`'s file into the vault; returns its vault-relative path. */
export function writeVaultObject(root: string, object: WorkspaceObject): string {
  const kind = objectKindForId(object.id)
  if (!kind) throw new Error(`No kind for ${object.id}.`)
  const path = vaultPathForObject(kind, object.id)
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileAtomicSync(join(root, path), serializeWorkspaceObject(kind, object, { preserveUnknownFrom: null }))
  return path
}

/** An in-process worker pair standing in for the service's threads (same handlers, same messages). */
function inProcessSpawners(writerOptions: IndexWriterOptions = {}): Pick<IndexServiceOptions, 'spawnReader' | 'spawnWriter'> {
  return {
    spawnWriter: (): WorkerEndpoint => inProcessWorker(createWriterHandler(nodeDeviceIndexPlatform, writerOptions) as never),
    spawnReader: (): WorkerEndpoint => inProcessWorker(createReaderHandler(nodeDeviceIndexPlatform) as never),
  }
}

/** A window's end of a port into the service: one request per read-model operation. */
export function windowPort() {
  const toService: Array<(message: unknown) => void> = []
  const received: IndexPortMessage[] = []
  const waiting = new Map<number, (outcome: IndexReadOutcome) => void>()
  let nextId = 1
  let closed = false
  const servicePort: ServicePort = {
    postMessage(message) {
      received.push(message)
      if (message.type === 'result') {
        const resolve = waiting.get(message.id)
        waiting.delete(message.id)
        resolve?.(message.ok ? { ok: true, value: unpackIndexValue(message.value) } : { ok: false, reason: message.reason })
      }
    },
    onMessage(listener) { toService.push(listener) },
    close() { closed = true },
  }
  const send = (message: unknown) => { for (const listener of toService) listener(message) }
  return {
    servicePort,
    received,
    get closed() { return closed },
    read(op: string, args: unknown, scope: IndexScope, supersedes?: string): { id: number; outcome: Promise<IndexReadOutcome> } {
      const id = nextId++
      const outcome = new Promise<IndexReadOutcome>((resolve) => waiting.set(id, resolve))
      send({ type: 'read', id, op, args, scope, ...(supersedes ? { supersedes } : {}) })
      return { id, outcome }
    },
    /** A write to the service's app-local stores (usage, embeddings); resolves with its outcome. */
    store(command: IndexStoreCommand): Promise<IndexReadOutcome> {
      const id = nextId++
      const outcome = new Promise<IndexReadOutcome>((resolve) => waiting.set(id, resolve))
      send({ type: 'store', id, command })
      return outcome
    },
    cancel(id: number) { send({ type: 'cancel', id }) },
    subscribe() { send({ type: 'subscribe' }) },
    /** Any message, as a compromised renderer could post it. */
    sendRaw(message: unknown) { send(message) },
  }
}

/** The service in-process, with a request/reply helper over its main-side commands. */
export async function startTestService(folder: string, options: Partial<IndexServiceOptions> & { writer?: IndexWriterOptions } = {}) {
  const events: IndexServiceEvent[] = []
  const replies = new Map<number, (event: IndexServiceEvent) => void>()
  let nextRequestId = 1
  const service = await startIndexService({
    folder,
    ...inProcessSpawners(options.writer),
    ...options,
    post(event) {
      events.push(event)
      if (event.type === 'reply') {
        replies.get(event.requestId)?.(event)
        replies.delete(event.requestId)
      }
    },
  })
  function request<T>(command: Record<string, unknown> & { type: IndexServiceCommand['type'] }): Promise<T> {
    const requestId = nextRequestId++
    return new Promise<T>((resolve, reject) => {
      replies.set(requestId, (event) => {
        if (event.type !== 'reply') return
        if (event.ok) resolve(event.value as T)
        else reject(new Error(indexReadMessage(event.reason)))
      })
      service.handle({ ...command, requestId } as IndexServiceCommand)
    })
  }
  return { service, events, request }
}

/**
 * The service in-process behind a stand-in for Electron's utility process (what
 * `createIndexServiceHost` forks): the host's tests and the app tests' device index
 * (src/test/deviceIndexTestService.ts). `sent`: every command after `start`.
 */
export function inProcessUtilityProcess(sent: IndexServiceCommand[] = []) {
  const listeners: { message: Array<(message: unknown) => void>; exit: Array<(code: number) => void> } = { message: [], exit: [] }
  let service: Promise<IndexService> | null = null
  const utility: UtilityProcessLike & { service: () => Promise<IndexService> } = {
    postMessage(message, transfer) {
      const command = message as IndexServiceStart | IndexServiceCommand
      if (command.type === 'start') {
        service = startIndexService({ folder: command.folder, ...inProcessSpawners(), post: (event: IndexServiceEvent) => { for (const listener of listeners.message) listener(event) } })
        liveIndexServices.push(service)
        return
      }
      sent.push(command)
      void service?.then((started) => started.handle(command, (transfer ?? []) as never))
    },
    on(event: 'message' | 'exit', listener: never) {
      (listeners[event] as unknown[]).push(listener)
      return undefined
    },
    pid: 7001,
    service: () => service as Promise<IndexService>,
  }
  return utility
}
