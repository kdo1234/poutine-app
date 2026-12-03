/**
 * Merge calls run here so a resolver can wait without stalling the pipe reader.
 * The wait is on this thread (`Atomics.wait`); the session thread writes the reply.
 */
import { parentPort, workerData } from 'node:worker_threads'
import { readFileSync } from 'node:fs'
import { writeFileAtomicSync } from '../../atomicWrite'
import { join } from 'node:path'
import { isRecord } from '../../../src/domain/unknownText'
import { dispatchGitCall, isEncodedValue, readHostProperty, workerThreadPort, type EncodedArg, type EncodedValue } from './remoteGitCall'

type WorkerStart = { dir: string; sab: SharedArrayBuffer }

const port = workerThreadPort(parentPort)
const start = workerData as WorkerStart
const flag = new Int32Array(start.sab)

const callbackWaitMs = 120_000

function callbackFile(callId: number, fn: number, kind: 'args' | 'result'): string {
  return join(start.dir, `${callId}-${fn}.${kind}`)
}

function answerCallback(callId: number, fn: number, args: EncodedValue[]): EncodedValue {
  writeFileAtomicSync(callbackFile(callId, fn, 'args'), JSON.stringify(args))
  Atomics.store(flag, 0, 0)
  port.postMessage({ op: 'callback', id: callId, fn })
  Atomics.wait(flag, 0, 0, callbackWaitMs)
  if (Atomics.load(flag, 0) !== 1) throw new Error('Remote Sync did not answer a merge callback.')
  const parsed: unknown = JSON.parse(readFileSync(callbackFile(callId, fn, 'result'), 'utf8'))
  if (!isRecord(parsed)) throw new Error('the merge callback returned a value this round cannot read')
  if (parsed.error === true) throw new Error(typeof parsed.message === 'string' && parsed.message ? parsed.message : 'the merge callback failed')
  const value: unknown = parsed.value
  if (!isEncodedValue(value)) throw new Error('the merge callback returned nothing')
  return value
}

port.on('message', (message: { op?: string; id?: number; global?: string; method?: string; name?: string; args?: EncodedArg[] }) => {
  const id = message.id ?? 0
  try {
    if (message.op === 'property') {
      port.postMessage({ op: 'js-result', id, value: readHostProperty(message.global ?? '', message.name ?? '') })
      return
    }
    if (message.op !== 'js') return
    const value = dispatchGitCall(message.global ?? '', message.method ?? '', message.args ?? [], (fn, args) => answerCallback(id, fn, args))
    port.postMessage({ op: 'js-result', id, value })
  } catch (error) {
    const text = error instanceof Error && error.message ? error.message : 'the merge call failed'
    port.postMessage({ op: 'js-error', id, message: text })
  }
})
