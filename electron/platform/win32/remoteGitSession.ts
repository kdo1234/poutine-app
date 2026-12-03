/**
 * One `PoutineGitRemote` process (SYNC-9). The token is a field of the stdin
 * command, never an argument. Merge calls are answered on these pipes.
 */
import { Worker } from 'node:worker_threads'
import { readFileSync } from 'node:fs'
import { writeFileAtomicSync } from '../../atomicWrite'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import type { Readable, Writable } from 'node:stream'
import { ensurePrivateDirectory, removeTree } from '../../atomicWrite'
import { appendEncodedText, commandOutputCapBytes, openPipedCommand, utf8ChunkDecoder } from '../../commandRunner'
import { diagnosticStackMaxChars } from '../../../src/domain/limits'
import { isRecord } from '../../../src/domain/unknownText'
import { isEncodedArg, type EncodedArg, type EncodedValue } from './remoteGitCall'
import type { GitRemoteConflictCommand } from '../../gitRemoteConflicts'

export type GitRemoteCommand = 'remote_sync_now' | 'remote_sync_push' | 'remote_sync_verify' | 'erase_remote_note_history' | 'remote_clone' | GitRemoteConflictCommand

export type GitRemoteRequest = {
  command: GitRemoteCommand
  repoPath: string
  remoteUrl: string
  remoteToken?: string
  remoteUsername?: string
  deviceId: string
  deviceName?: string
  objectPath?: string
  previewOnly?: boolean
  conflictId?: string
  decision?: string
  resolutions?: ReadonlyArray<{ id: string; decision: string; value?: string }>
}

export type GitRemoteResult = {
  /** A conflict command's answer (gitRemoteConflicts.ts). */
  payload?: unknown
  status: string
  message: string
  errorCode?: string
  readOnly?: boolean
  rewrittenCommits?: number
  /** `remote_clone`: the id of the vault it opened. */
  vaultId?: string
}

type JsRequest = { op: 'js' | 'property'; id: number; global?: string; method?: string; name?: string; args?: EncodedArg[] }

function encodedArgs(value: unknown): EncodedArg[] | undefined {
  if (!Array.isArray(value)) return undefined
  const args: EncodedArg[] = []
  for (const item of value) {
    if (!isEncodedArg(item)) return undefined
    args.push(item)
  }
  return args
}

function jsRequest(message: Record<string, unknown>): JsRequest | null {
  if ((message.op !== 'js' && message.op !== 'property') || typeof message.id !== 'number') return null
  return {
    op: message.op,
    id: message.id,
    global: typeof message.global === 'string' ? message.global : undefined,
    method: typeof message.method === 'string' ? message.method : undefined,
    name: typeof message.name === 'string' ? message.name : undefined,
    args: encodedArgs(message.args),
  }
}

type Launch = {
  stdin: Writable
  stdout: Readable
  stderr: Readable
  finished: Promise<number | null>
}

const workerEntry = join(dirname(fileURLToPath(import.meta.url)), import.meta.url.endsWith('.ts') ? 'remoteGitCallWorker.ts' : 'remoteGitCallWorker.js')

/** How long one round may run, including the fetch. */
export const remoteGitRoundTimeoutMs = 15 * 60_000

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  const copy = (key: string, value: string | undefined) => {
    if (value) env[key] = value
  }
  copy('SYSTEMROOT', process.env.SYSTEMROOT)
  copy('PATH', process.env.PATH)
  copy('TEMP', process.env.TEMP)
  copy('TMP', process.env.TMP)
  copy('PATHEXT', process.env.PATHEXT)
  copy('USERPROFILE', process.env.USERPROFILE)
  copy('HOMEDRIVE', process.env.HOMEDRIVE)
  copy('HOMEPATH', process.env.HOMEPATH)
  copy('APPDATA', process.env.APPDATA)
  copy('COMSPEC', process.env.COMSPEC)
  copy('WINDIR', process.env.WINDIR)
  return env
}

function redact(text: string, token: string | undefined): string {
  if (!token) return text
  return text.split(token).join('[token]')
}

function takeLines(buffer: string): { lines: string[]; rest: string } {
  const lines: string[] = []
  let rest = buffer
  while (true) {
    const at = rest.indexOf('\n')
    if (at < 0) break
    const line = rest.slice(0, at).endsWith('\r') ? rest.slice(0, at - 1) : rest.slice(0, at)
    lines.push(line)
    rest = rest.slice(at + 1)
  }
  return { lines, rest }
}

function commandJson(request: GitRemoteRequest): string {
  const body: Record<string, unknown> = {
    command: request.command,
    repoPath: request.repoPath,
    remoteUrl: request.remoteUrl,
    deviceId: request.deviceId,
  }
  if (request.remoteToken) body.remoteToken = request.remoteToken
  if (request.remoteUsername) body.remoteUsername = request.remoteUsername
  if (request.deviceName) body.deviceName = request.deviceName
  if (request.objectPath) body.objectPath = request.objectPath
  if (request.previewOnly) body.previewOnly = true
  if (request.conflictId) body.conflictId = request.conflictId
  if (request.decision) body.decision = request.decision
  if (request.resolutions) body.resolutions = request.resolutions
  return JSON.stringify(body)
}

function resultFrom(message: Record<string, unknown>): GitRemoteResult | null {
  if (message.op !== 'done') return null
  const status = typeof message.status === 'string' ? message.status : 'error'
  const text = typeof message.message === 'string' ? message.message : 'Remote Sync failed.'
  const result: GitRemoteResult = { status, message: text }
  if (typeof message.errorCode === 'string') result.errorCode = message.errorCode
  if (message.readOnly === true) result.readOnly = true
  if (message.payload !== undefined) result.payload = message.payload
  if (typeof message.rewrittenCommits === 'number') result.rewrittenCommits = message.rewrittenCommits
  if (typeof message.vaultId === 'string') result.vaultId = message.vaultId
  return result
}

export async function runGitRemoteProcess(input: {
  file: string
  args?: string[]
  request: GitRemoteRequest
  /** Test double for the merge answer. Production uses the call worker. */
  answer?: (request: JsRequest) => Promise<EncodedValue>
  launch?: (file: string, args: string[], env: Record<string, string>) => Launch
}): Promise<GitRemoteResult> {
  const token = input.request.remoteToken
  const env = childEnv()
  const launch = input.launch ?? ((file, args, childEnvironment) => {
    const child = openPipedCommand(file, args, { exactEnv: true, env: childEnvironment, timeoutMs: remoteGitRoundTimeoutMs })
    return {
      stdin: child.stdin,
      stdout: child.stdout,
      stderr: child.stderr,
      finished: new Promise((resolve) => {
        child.once('error', () => resolve(1))
        child.once('close', (code) => resolve(code))
      }),
    }
  })
  const child = launch(input.file, input.args ?? [], env)
  const dir = input.answer ? '' : ensurePrivateDirectory(join(tmpdir(), `poutine-remote-git-${randomUUID()}`))
  const sab = new SharedArrayBuffer(4)
  const flag = new Int32Array(sab)
  let worker: Worker | null = null
  const waiters = new Map<number, { resolve: (value: EncodedValue) => void; reject: (error: Error) => void }>()
  let stderr = ''
  const decodeStderr = utf8ChunkDecoder()
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (part: string) => {
    stderr = appendEncodedText(stderr, decodeStderr(part))
    if (stderr.length > commandOutputCapBytes) stderr = stderr.slice(stderr.length - diagnosticStackMaxChars)
  })
  if (!input.answer) {
    worker = new Worker(workerEntry, { execArgv: [], workerData: { dir, sab } })
    worker.on('exit', () => {
      for (const waiter of waiters.values()) waiter.reject(new Error('the merge worker stopped'))
      waiters.clear()
    })
    worker.on('message', (message: { op?: string; id?: number; fn?: number; value?: EncodedValue; message?: string }) => {
      if (message.op === 'callback' && message.id != null && message.fn != null) {
        const args = encodedArgs(JSON.parse(readFileSync(join(dir, `${message.id}-${message.fn}.args`), 'utf8')) as unknown)
        if (!args) return
        child.stdin.write(`${JSON.stringify({ op: 'callback', id: message.id, fn: message.fn, args })}\n`)
        return
      }
      const waiter = message.id == null ? undefined : waiters.get(message.id)
      if (!waiter) return
      waiters.delete(message.id as number)
      if (message.op === 'js-result' && message.value) waiter.resolve(message.value)
      else waiter.reject(new Error(message.message || 'the merge call failed'))
    })
  }
  const answer = input.answer ?? ((request: JsRequest) => new Promise<EncodedValue>((resolve, reject) => {
    waiters.set(request.id, { resolve, reject })
    worker?.postMessage(request)
  }))

  let pending = ''
  let settled: GitRemoteResult | null = null
  const fail = (message: string): GitRemoteResult => ({ status: 'error', errorCode: 'sync_failed', message: redact(message, token) })
  try {
    child.stdin.write(`${commandJson(input.request)}\n`)
    child.stdout.setEncoding('utf8')
    const decodeStdout = utf8ChunkDecoder()
    for await (const part of child.stdout) {
      pending = appendEncodedText(pending, decodeStdout(part as string))
      if (pending.length > commandOutputCapBytes) return fail('Remote Sync wrote more than this round can read.')
      const taken = takeLines(pending)
      pending = taken.rest
      for (const line of taken.lines) {
        if (!line.trim()) continue
        let message: Record<string, unknown>
        try {
          const parsed: unknown = JSON.parse(line)
          if (!isRecord(parsed)) return fail('Remote Sync returned a line that was not JSON.')
          message = parsed
        } catch {
          return fail('Remote Sync returned a line that was not JSON.')
        }
        if (message.op === 'callback-result' || message.op === 'callback-error') {
          const id = message.id
          const fn = message.fn
          if (typeof id !== 'number' || typeof fn !== 'number') continue
          const body = message.op === 'callback-error'
            ? { error: true, message: typeof message.message === 'string' ? message.message : 'the merge callback failed' }
            : { value: message.value }
          writeFileAtomicSync(join(dir, `${id}-${fn}.result`), JSON.stringify(body))
          Atomics.store(flag, 0, 1)
          Atomics.notify(flag, 0)
          continue
        }
        if (message.op === 'js' || message.op === 'property') {
          const request = jsRequest(message)
          if (!request) continue
          // Keep reading. A resolver callback arrives on stdout while this call is still running.
          void (async () => {
            try {
              const value = await answer(request)
              child.stdin.write(`${JSON.stringify({ op: 'js-result', id: request.id, value })}\n`)
            } catch (error: unknown) {
              const text = error instanceof Error && error.message ? error.message : 'the merge call failed'
              child.stdin.write(`${JSON.stringify({ op: 'js-error', id: request.id, message: text })}\n`)
            }
          })()
          continue
        }
        const done = resultFrom(message)
        if (done) {
          settled = { ...done, message: redact(done.message, token) }
          break
        }
      }
      if (settled) break
    }
    if (!settled) {
      const tail = redact(stderr.trim(), token)
      return fail(tail || 'Remote Sync stopped before it finished.')
    }
    return settled
  } finally {
    try { child.stdin.end() } catch {
      // best-effort: a closed pipe is already stopped
    }
    await child.finished
    if (worker) await worker.terminate()
    if (dir) {
      try {
        await removeTree(dir)
      } catch {
        // best-effort: a temp directory the next round does not read
      }
    }
  }
}
