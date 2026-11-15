import { parentPort, workerData } from 'node:worker_threads'
import { nodeDeviceIndexPlatform } from '../../src/services/deviceIndex/nodePlatform'
import type { WriterWorkerRequest } from '../../src/services/deviceIndex/protocol'
import { desktopRebuildChunkSize } from '../../src/services/deviceIndex/indexWriter'
import { createWriterHandler } from '../../src/services/deviceIndex/workerHandlers'

// The index service's writer thread (`src/services/deviceIndex/workerHandlers.ts`): the index file's
// one write connection; commands run one at a time, in order.
const port = parentPort
if (!port) throw new Error('writerWorker runs as a worker thread of the index service.')
// A test may start the thread with `workerData: { rebuildChunkSize }` to see the chunking on a small vault.
const rebuildChunkSize = (workerData as { rebuildChunkSize?: number } | null)?.rebuildChunkSize ?? desktopRebuildChunkSize
const handle = createWriterHandler(nodeDeviceIndexPlatform, { rebuildChunkSize })
port.on('message', (request: WriterWorkerRequest) => port.postMessage(handle(request)))
