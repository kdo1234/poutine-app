import { parentPort, workerData } from 'node:worker_threads'
import { darwinScan } from './openFileHolders.ts'

// The git lock sweep's process walk (electron/openFileHolders.ts `scanOpenFiles`), off the main
// process: one request in `workerData`, one reply, then the thread ends.
const request = workerData as { paths: string[]; repo: string }
parentPort?.postMessage(darwinScan(request.paths, request.repo))
