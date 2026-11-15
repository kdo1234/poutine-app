import type { ReaderPort, WriterPort } from './dispatcher'
import { indexReadMessage } from '../../src/services/readModel/client/indexWireProtocol'
import type { IndexReadOutcome, WorkerReply } from '../../src/services/deviceIndex/protocol'

/**
 * The service side's RPC over its worker threads. The threads' message handlers are the device
 * index's shared ones (`src/services/deviceIndex/workerHandlers.ts`, also the iOS owner's): the
 * thread entries, `readerWorker.ts` and `writerWorker.ts`, only bind them to `parentPort`, and
 * tests run them in-process (`inProcessWorker`).
 */

/** A worker thread as the service sees it (a `node:worker_threads` Worker, or an in-process stand-in). */
export type WorkerEndpoint = {
  postMessage(message: unknown): void
  on(event: 'message', listener: (message: unknown) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'exit', listener: (code: number) => void): unknown
  terminate(): unknown
}

/** Request/reply over a worker: each call gets the reply with its job id; a worker that dies fails every pending call. */
function workerRpc(endpoint: WorkerEndpoint) {
  let nextJobId = 1
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  const failAll = (error: Error) => {
    for (const waiter of pending.values()) waiter.reject(error)
    pending.clear()
  }
  endpoint.on('message', (message) => {
    const reply = message as WorkerReply
    const waiter = pending.get(reply.jobId)
    if (!waiter) return
    pending.delete(reply.jobId)
    if (reply.ok) waiter.resolve(reply.value)
    else waiter.reject(Object.assign(new Error(indexReadMessage(reply.reason)), { code: reply.reason }))
  })
  endpoint.on('error', (error) => failAll(error))
  endpoint.on('exit', (code) => failAll(new Error(`The index worker exited (${code}).`)))
  return {
    call(request: Record<string, unknown>): Promise<unknown> {
      const jobId = nextJobId++
      return new Promise((resolve, reject) => {
        pending.set(jobId, { resolve, reject })
        endpoint.postMessage({ ...request, jobId })
      })
    },
    terminate: () => endpoint.terminate(),
  }
}

export function readerPort(endpoint: WorkerEndpoint): ReaderPort & { close(): Promise<unknown>; terminate(): unknown } {
  const rpc = workerRpc(endpoint)
  return {
    read: (op, args, scope) => rpc.call({ type: 'read', op, args, scope }) as Promise<IndexReadOutcome>,
    open: async (path) => { await rpc.call({ type: 'open', path }) },
    close: () => rpc.call({ type: 'close' }),
    terminate: () => rpc.terminate(),
  }
}

export function writerPort(endpoint: WorkerEndpoint): WriterPort & { terminate(): unknown } {
  const rpc = workerRpc(endpoint)
  return {
    call: (command) => rpc.call({ command }),
    terminate: () => rpc.terminate(),
  }
}

/**
 * An in-process stand-in for a worker thread running `handle` (tests, and nothing else):
 * the same messages, delivered asynchronously.
 */
export function inProcessWorker(handle: (request: never) => WorkerReply | Promise<WorkerReply>): WorkerEndpoint {
  const listeners: Array<(message: unknown) => void> = []
  return {
    postMessage(message) {
      void (async () => {
        await Promise.resolve()
        const reply = await handle(message as never)
        for (const listener of listeners) listener(reply)
      })()
    },
    on(event: string, listener: (value: never) => void) {
      if (event === 'message') listeners.push(listener as (message: unknown) => void)
      return undefined
    },
    terminate() { return undefined },
  }
}
