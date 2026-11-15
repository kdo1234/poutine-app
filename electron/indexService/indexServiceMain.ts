import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { IndexPortMessage, IndexServiceCommand, IndexServiceEvent, IndexServiceStart } from '../../src/services/deviceIndex/protocol'
import { errorMessage } from '../../src/domain/errors'
import { isReadModelPerfNote } from '../../src/services/readModel/readModelPerf'
import { startIndexService, type IndexService, type ServicePort } from './indexService'
import type { WorkerEndpoint } from './workers'

/**
 * The index service's utility-process entry (`utilityProcess.fork` from Electron main,
 * `electron/indexServiceHost.ts`). Plain Electron/Node: `process.parentPort` to main, one
 * transferred MessagePort per window, `node:worker_threads` for the writer and the readers
 * (built beside this file: `indexWriterWorker.js`, `indexReaderWorker.js`).
 */

type ElectronMessagePort = {
  on(event: 'message', listener: (event: { data: unknown }) => void): void
  on(event: 'close', listener: () => void): void
  start(): void
  postMessage(message: unknown): void
  close(): void
}

type ParentPort = {
  on(event: 'message', listener: (event: { data: unknown; ports: ElectronMessagePort[] }) => void): void
  postMessage(message: unknown): void
}

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort
if (!parentPort) throw new Error('indexServiceMain runs as an Electron utility process.')
const parent = parentPort

const here = dirname(fileURLToPath(import.meta.url))
const post = (event: IndexServiceEvent) => parent.postMessage(event)

/** A worker thread of this utility process (not a child process: it shares the service's environment). */
function startWorker(file: string): WorkerEndpoint {
  const worker = new Worker(join(here, file))
  worker.on('message', (message: unknown) => {
    if (!isReadModelPerfNote(message)) return
    post({ type: 'log', level: 'info', event: message.event, details: { durationMs: message.durationMs, count: message.count } })
  })
  return worker
}

function servicePort(port: ElectronMessagePort): ServicePort {
  port.start()
  return {
    postMessage: (message: IndexPortMessage) => port.postMessage(message),
    onMessage: (listener) => port.on('message', (event) => listener(event.data)),
    close: () => port.close(),
  }
}

// A bad message never ends the service for every window (SEC-1, READ-6): each message is
// handled inside a try (`handleSafely`, and the port handler in indexService.ts), and a stray
// rejection is logged, not fatal. An exception outside both leaves state nobody can vouch for:
// it is logged and the process exits, and main forks a fresh service (as for a stuck reader).
process.on('unhandledRejection', (reason) => post({ type: 'log', level: 'error', event: 'index_service.unhandled_rejection', details: { message: errorMessage(reason) } }))
process.on('uncaughtException', (error) => {
  post({ type: 'log', level: 'error', event: 'index_service.uncaught_exception', details: { message: errorMessage(error) } })
  process.exit(70)
})

function handleSafely(started: IndexService, command: IndexServiceCommand, ports: ElectronMessagePort[]) {
  try {
    started.handle(command, ports.map(servicePort))
  } catch (error) {
    post({ type: 'log', level: 'error', event: 'index_service.command_failed', details: { message: errorMessage(error) } })
  }
}
let service: IndexService | null = null
let starting: Promise<IndexService> | null = null
const early: Array<{ command: IndexServiceCommand; ports: ElectronMessagePort[] }> = []

parent.on('message', (event) => {
  const message = event.data as IndexServiceStart | IndexServiceCommand | null
  if (typeof message !== 'object' || message === null || typeof message.type !== 'string') {
    post({ type: 'log', level: 'warn', event: 'index_service.command_refused', details: { reason: 'not a command' } })
    return
  }
  if (message.type === 'start') {
    starting ??= startIndexService({
      folder: message.folder,
      readerCount: message.readerCount,
      walFrameLimit: message.walFrameLimit,
      readBudgetMs: message.readBudgetMs,
      // A reader stuck past every limit (a native query that never returns): restart (main forks a new service).
      exit: (code) => process.exit(code),
      spawnWriter: () => startWorker('indexWriterWorker.js'),
      spawnReader: () => startWorker('indexReaderWorker.js'),
      post,
    })
    void (async () => {
      let started
      try {
        started = await starting
      } catch (error: unknown) {
        post({ type: 'log', level: 'error', event: 'index_service.start_failed', details: { message: errorMessage(error) } })
        process.exit(1)
        return
      }
      service = started
      for (const queued of early.splice(0)) handleSafely(started, queued.command, queued.ports)
    })()
    return
  }
  if (!service) {
    early.push({ command: message, ports: event.ports })
    return
  }
  handleSafely(service, message, event.ports)
})
