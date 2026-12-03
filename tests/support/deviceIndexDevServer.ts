import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { relativePathLeavesRoot } from '../../electron/vaultRelativePath'
import { createTestDeviceIndex, type TestDeviceIndex } from '../../src/test/deviceIndexTestService'
import { indexValueJson, unpackIndexValue } from '../../src/services/readModel/client/wireValues'
import { indexReadFailure, type IndexChangedEvent, type IndexPortMessage, type ServicePortLike } from '../../src/services/readModel/client/indexWireProtocol'

/**
 * The browser harness's device index (READ-6): the dev server's endpoint under
 * `/__poutine-index/<session>/` speaks the SAME fetch protocol as the iOS owner's
 * `poutine-index:` scheme (src/services/readModel/client/schemeFetchTransport.ts) — `read`
 * (`POST read?id=&op=&scope=[&supersedes=]`, the arguments as the wire-JSON body, the outcome
 * as the answer), `store`, and the change broadcasts as an event stream (`GET events`). Behind
 * it, one page's device index: the desktop's own TypeScript service and host in-process on
 * node:sqlite (src/test/deviceIndexTestService.ts), indexing the page's vaults from files the
 * page hands it (`vault`, then every write as `changed`) into a temporary folder — so a
 * browser page reads through the same client and protocol a web view does, with no sql.js and
 * no index in the page. The platform calls (`ready`, `indexed`, `rebuild`, `copy-original`)
 * answer what the iOS plugin's index methods answer. Loaded by the dev server only when
 * POUTINE_DEVICE_INDEX_HARNESS=1 (tests/support/deviceIndexHarnessPlugin.ts).
 */

type Session = {
  index: TestDeviceIndex
  port: ServicePortLike
  /** Reads waiting for their result, by request id. */
  pending: Map<number, (message: Record<string, unknown>) => void>
  /** Each page vault root and the folder its files are written to. */
  vaults: Map<string, string>
  events: Set<ServerResponse>
  folder: string
  lastUsed: number
}

const sessions = new Map<string, Session>()
/** A page gone without saying so (closed tab, crashed test) is dropped after this long unused. */
const idleSessionMs = 10 * 60_000
let nextStoreId = -1

function session(id: string): Session {
  const known = sessions.get(id)
  if (known) {
    known.lastUsed = Date.now()
    return known
  }
  const index = createTestDeviceIndex()
  const port = index.platform.openIndexServicePort()
  const created: Session = { index, port, pending: new Map(), vaults: new Map(), events: new Set(), folder: mkdtempSync(join(tmpdir(), 'poutine-harness-index-')), lastUsed: Date.now() }
  port.addEventListener('message', ({ data }) => {
    const message = data as IndexPortMessage & Record<string, unknown>
    if (message.type === 'result' && typeof message.id === 'number') {
      const resolve = created.pending.get(message.id)
      created.pending.delete(message.id)
      resolve?.(message)
    } else if (message.type === 'changed') {
      const { type, ...event } = message
      void type
      const line = `data: ${JSON.stringify(event satisfies Partial<IndexChangedEvent>)}\n\n`
      for (const stream of created.events) stream.write(line)
    }
  })
  port.postMessage({ type: 'subscribe' })
  sessions.set(id, created)
  dropIdleSessions()
  return created
}

function dropIdleSessions() {
  const now = Date.now()
  for (const [id, entry] of sessions) {
    if (now - entry.lastUsed > idleSessionMs && entry.events.size === 0) void closeSession(id)
  }
}

async function closeSession(id: string) {
  const entry = sessions.get(id)
  if (!entry) return
  sessions.delete(id)
  for (const stream of entry.events) stream.end()
  entry.port.close()
  await entry.index.close()
  rmSync(entry.folder, { recursive: true, force: true })
}

function body(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => { text += chunk })
    req.on('end', () => resolve(text))
    req.on('error', reject)
  })
}

function json(res: ServerResponse, value: unknown, status = 200) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(value ?? null))
}

function realRoot(entry: Session, root: string) {
  const folder = entry.vaults.get(root.replace(/\/+$/u, ''))
  if (!folder) throw new Error(`${root} is not a vault of this page.`)
  return folder
}

function writeVaultFile(folder: string, path: string, content: string | null) {
  const target = join(folder, path)
  // By relative path: Windows joins with `\`, so a `/` prefix test refused every file there.
  const inside = relative(folder, target)
  if (!inside || relativePathLeavesRoot(inside)) throw new Error(`${path} is outside the vault.`)
  if (content === null) {
    rmSync(target, { force: true })
    return
  }
  mkdirSync(dirname(target), { recursive: true })
  // Written whole, then renamed: the service never reads a half-written file.
  writeFileSync(`${target}.harness-tmp`, content)
  renameSync(`${target}.harness-tmp`, target)
}

/** One read through the page's port: the outcome JSON the scheme answers. */
function read(entry: Session, url: URL, args: string, req: IncomingMessage): Promise<string> {
  const id = Number(url.searchParams.get('id'))
  const supersedes = url.searchParams.get('supersedes')
  return new Promise((resolve) => {
    entry.pending.set(id, ({ type, id: requestId, ...outcome }) => {
      void type
      void requestId
      resolve(indexValueJson(outcome))
    })
    // The page aborted the fetch (a superseded or closed read): the service cancels it.
    req.on('close', () => {
      if (!entry.pending.has(id)) return
      entry.pending.delete(id)
      entry.port.postMessage({ type: 'cancel', id })
      resolve(indexValueJson(indexReadFailure('cancelled')))
    })
    entry.port.postMessage({
      type: 'read',
      id,
      op: url.searchParams.get('op') ?? '',
      args: unpackIndexValue(JSON.parse(args || 'null')),
      scope: JSON.parse(url.searchParams.get('scope') ?? '""') as unknown,
      ...(supersedes ? { supersedes } : {}),
    })
  })
}

function store(entry: Session, command: string): Promise<string> {
  const id = nextStoreId--
  return new Promise((resolve) => {
    entry.pending.set(id, ({ type, id: requestId, ...outcome }) => {
      void type
      void requestId
      resolve(indexValueJson(outcome))
    })
    entry.port.postMessage({ type: 'store', id, command: JSON.parse(command) as unknown })
  })
}

/**
 * The dev server's handler for `/__poutine-index/...` (`req.url` is below that prefix).
 * @public Called through server.ssrLoadModule in deviceIndexHarnessPlugin.ts, which knip cannot follow.
 */
export async function handleDeviceIndexRequest(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'https://harness.invalid')
  const [, sessionId = '', action = ''] = url.pathname.split('/')
  if (!/^[\w-]{6,64}$/u.test(sessionId)) return json(res, { ok: false, message: 'No harness session.' }, 400)
  if (action === 'close') {
    await closeSession(sessionId)
    return json(res, { ok: true })
  }
  const entry = session(sessionId)
  if (action === 'events') {
    res.statusCode = 200
    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-store')
    res.write(': device index events\n\n')
    entry.events.add(res)
    req.on('close', () => { entry.events.delete(res) })
    return
  }
  const text = await body(req)
  try {
    if (action === 'read') {
      res.setHeader('Content-Type', 'application/json')
      res.end(await read(entry, url, text, req))
      return
    }
    if (action === 'store') {
      res.setHeader('Content-Type', 'application/json')
      res.end(await store(entry, text))
      return
    }
    const request = JSON.parse(text || '{}') as { root?: string; files?: Record<string, string>; path?: string; content?: string | null; vaultId?: string }
    const root = String(request.root ?? '').replace(/\/+$/u, '')
    switch (action) {
      case 'vault': {
        let folder = entry.vaults.get(root)
        if (!folder) {
          folder = join(entry.folder, `vault_${entry.vaults.size + 1}`)
          mkdirSync(folder, { recursive: true })
          entry.vaults.set(root, folder)
          entry.index.register({ displayRoot: root, realRoot: folder })
        }
        for (const [path, content] of Object.entries(request.files ?? {})) writeVaultFile(folder, path.replace(/^\/+/u, ''), content)
        return json(res, { ok: true })
      }
      case 'changed': {
        const path = String(request.path ?? '').replace(/^\/+/u, '')
        writeVaultFile(realRoot(entry, root), path, typeof request.content === 'string' ? request.content : null)
        // The vault's write queue reports the write to the device index.
        entry.index.queueChanged(root, path, typeof request.content === 'string' ? 'change' : 'unlink')
        return json(res, { ok: true })
      }
      case 'ready':
        realRoot(entry, root)
        return json(res, await entry.index.platform.indexServiceVaultReady(root))
      case 'indexed':
        return json(res, { indexed: await entry.index.platform.indexServiceIndexed(root) })
      case 'rebuild':
        return json(res, { indexed: await entry.index.platform.rebuildVaultInIndexService(root) })
      case 'copy-original':
        return json(res, { root: await entry.index.platform.indexedCopyOriginal(String(request.vaultId ?? ''), root) })
      default:
        return json(res, { ok: false, message: `Unknown harness call ${action}.` }, 404)
    }
  } catch (error) {
    return json(res, { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) }, 500)
  }
}
