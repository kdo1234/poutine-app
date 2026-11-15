import { parentPort } from 'node:worker_threads'
import { nodeDeviceIndexPlatform } from '../../src/services/deviceIndex/nodePlatform'
import type { ReaderWorkerRequest } from '../../src/services/deviceIndex/protocol'
import { createReaderHandler } from '../../src/services/deviceIndex/workerHandlers'
import { setReadModelPerfNote } from '../../src/services/readModel/readModelPerf'

// An index service reader thread (`src/services/deviceIndex/workerHandlers.ts`): its own read-only
// connection to the index file, one read-model operation at a time.
const port = parentPort
if (!port) throw new Error('readerWorker runs as a worker thread of the index service.')
// Slow searches and lists. The service forwards the note; a perf line never fails the read.
setReadModelPerfNote((event, durationMs, count) => {
  try {
    port.postMessage({ type: 'perf', event, durationMs, count })
  } catch {
    // best-effort: a closed port drops the perf line and the read still returns
  }
})
const handle = createReaderHandler(nodeDeviceIndexPlatform)
port.on('message', (request: ReaderWorkerRequest) => port.postMessage(handle(request)))
