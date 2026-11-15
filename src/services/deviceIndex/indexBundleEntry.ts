import { indexReadFailure } from '../readModel/client/indexWireProtocol'
import { indexValueJson, unpackIndexValue } from '../readModel/client/wireValues'
import { workspaceIndexSchemaVersion } from '../sqliteIndex'
import { vaultKeyForRootFrom, type IndexWriterOptions } from './indexWriter'
import { jscDeviceIndexPlatform } from './jscPlatform'
import type { IndexScope, ReaderWorkerRequest, WorkerReply, WriterWorkerRequest } from './protocol'
import { createReaderHandler, createWriterHandler } from './workerHandlers'
import { decodeJsonOrThrow, isNumber, isOptional, isShape, isString, isStringArray, isTaggedRecord } from '../../domain/jsonDecode'

const isIndexWriterOptions = isShape<IndexWriterOptions>({
  rootCarriesVault: isOptional((value): value is NonNullable<IndexWriterOptions['rootCarriesVault']> => typeof value === 'function'),
  rebuildChunkSize: isOptional(isNumber),
})

const isWriterWorkerRequest = (value: unknown): value is WriterWorkerRequest =>
  isShape<{ jobId: number; command: object }>({ jobId: isNumber, command: isTaggedRecord<{ type: string }> })(value)

const isIndexScope = (value: unknown): value is IndexScope => isString(value) || isStringArray(value)


/**
 * The JavaScriptCore entry of the device index (READ-6, iOS): scripts/build-index-bundle.mjs
 * bundles this file and its imports into PoutineIndexBundle.generated.swift, and the iOS owner
 * (`PoutineIndexEngine`, swift/PoutineIndexCore) evaluates it once in each of its threads'
 * contexts — the writer's and every reader's — and calls `globalThis.PoutineIndexEngine`.
 * The handlers are the desktop service's (`workerHandlers.ts`: the same writer, the same read
 * registry), over the native connections and file reads of that thread (`jscPlatform.ts`).
 * Requests and replies cross as JSON text. No Node or DOM API is reachable from here.
 */

type Handler<Request> = (request: Request) => WorkerReply

let writer: Handler<WriterWorkerRequest> | null = null
let reader: Handler<ReaderWorkerRequest> | null = null

function noHandler(): string {
  return JSON.stringify({ jobId: 0, ...indexReadFailure('failed') })
}

const poutineIndexEngine = {
  version: 1,
  schemaVersion: workspaceIndexSchemaVersion,
  /** This context is the owner's writer (`IndexWriterOptions` as JSON: the rebuild chunk size). */
  startWriter(optionsJson: string) {
    writer = createWriterHandler(jscDeviceIndexPlatform, decodeJsonOrThrow(optionsJson || '{}', isIndexWriterOptions))
  },
  /** This context is one of the owner's readers. */
  startReader() {
    reader = createReaderHandler(jscDeviceIndexPlatform)
  },
  /** One writer command (`WriterWorkerRequest`) → its `WorkerReply` (plain JSON: the owner decodes it). */
  write(requestJson: string): string {
    if (!writer) return noHandler()
    return JSON.stringify(writer(decodeJsonOrThrow(requestJson, isWriterWorkerRequest)))
  },
  /** One reader request (`open`, `vaults`, `close`) → its `WorkerReply` (plain JSON). */
  reader(requestJson: string): string {
    if (!reader) return noHandler()
    return JSON.stringify(reader(decodeJsonOrThrow(requestJson, isTaggedRecord<ReaderWorkerRequest>)))
  },
  /** One read-model operation → its outcome (`IndexReadOutcome`, the value packed), as wire JSON. */
  read(op: string, argsJson: string, scopeJson: string): string {
    if (!reader) return JSON.stringify(indexReadFailure('closed'))
    const reply = reader({ type: 'read', jobId: 0, op, args: unpackIndexValue(JSON.parse(argsJson || 'null')), scope: decodeJsonOrThrow(scopeJson, isIndexScope) })
    return indexValueJson(reply.ok ? reply.value : indexReadFailure(reply.reason))
  },
  /** The key the vault at `root` is indexed under (its stamped id, else its path id). */
  vaultKeyForRoot(root: string): string {
    return vaultKeyForRootFrom(jscDeviceIndexPlatform, root)
  },
}

;(globalThis as { PoutineIndexEngine?: typeof poutineIndexEngine }).PoutineIndexEngine = poutineIndexEngine
