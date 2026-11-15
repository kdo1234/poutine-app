import { IndexWriter, type IndexWriterOptions } from './indexWriter'
import { openIndexReader, type IndexReader } from './indexReader'
import type { DeviceIndexPlatform } from './platform'
import { indexReadFailure, indexReadReasonFrom } from '../readModel/client/indexWireProtocol'
import type { IndexReadOutcome, ReaderWorkerRequest, WorkerReply, WriterCommand, WriterWorkerRequest } from './protocol'

/**
 * The device index's owner threads as message handlers, the same on both owners: the desktop
 * service's worker threads (`electron/indexService/readerWorker.ts`, `writerWorker.ts`; tests
 * run them in-process) and the iOS owner's JavaScriptCore contexts (`indexBundleEntry.ts`).
 * One request at a time, answered synchronously.
 */

function failure(jobId: number, code: unknown = 'failed'): WorkerReply {
  return { jobId, ...indexReadFailure(indexReadReasonFrom(code)) }
}

/** A reader thread: one read-only connection, one operation at a time. */
export function createReaderHandler(platform: DeviceIndexPlatform) {
  let reader: IndexReader | null = null
  return (request: ReaderWorkerRequest): WorkerReply => {
    try {
      if (request.type === 'open') {
        reader?.close()
        reader = openIndexReader(platform, request.path)
        return { jobId: request.jobId, ok: true, value: null }
      }
      if (request.type === 'vaults') {
        return { jobId: request.jobId, ok: true, value: reader ? reader.vaults() : [] }
      }
      if (request.type === 'close') {
        reader?.close()
        reader = null
        return { jobId: request.jobId, ok: true, value: null }
      }
      const outcome: IndexReadOutcome = reader
        ? reader.executeReadOp(request.op, request.args, request.scope)
        : indexReadFailure('closed')
      return { jobId: request.jobId, ok: true, value: outcome }
    } catch {
      return failure(request.jobId)
    }
  }
}

/** The writer thread: the one write connection; commands run one at a time, in order. */
export function createWriterHandler(platform: DeviceIndexPlatform, options: IndexWriterOptions = {}) {
  let writer: IndexWriter | null = null
  const opened = () => {
    if (!writer) throw new Error('The index writer has no file open.')
    return writer
  }
  function run(command: WriterCommand): unknown {
    switch (command.type) {
      case 'open':
        writer?.close()
        writer = IndexWriter.open(platform, command.path, options)
        return null
      case 'open-vault':
        return opened().openVault(command.vaultId, command.root)
      case 'forget-vault':
        return opened().forgetVaultRoot(command.root)
      case 'apply':
        return opened().apply(command)
      case 'rebuild':
        return opened().rebuild(command)
      case 'committed':
        return opened().recordCommit(command)
      case 'store':
        return opened().store(command.command)
      case 'checkpoint':
        return opened().checkpoint(command.mode)
      case 'vaults':
        return opened().vaults()
      case 'stats':
        return writer ? { ...writer.stats } : null
      case 'close':
        writer?.close()
        writer = null
        return null
    }
  }
  return (request: WriterWorkerRequest): WorkerReply => {
    try {
      return { jobId: request.jobId, ok: true, value: run(request.command) }
    } catch {
      return failure(request.jobId)
    }
  }
}
