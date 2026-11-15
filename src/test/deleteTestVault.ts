import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { applyVaultQueueOp, readVaultQueueFileBytes } from '../../electron/vaultQueueApply'
import { createVaultWriteQueue, type VaultFileOp, VaultOpPartialError } from '../../electron/vaultWriteQueue'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from '../domain/objectYaml'
import { objectKinds } from '../domain/objectKindConfig'
import { objectRelativePath } from '../domain/objectStorage'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import { deleteOperationTrashRoot, type DeleteOperationPorts } from '../app/objectDeleteOperation'
import type { DeleteGatePorts, DeleteHolder, DeleteTarget, LinkerFile } from '../app/deleteGate'
import type { DeleteMemberInput } from '../app/objectDeleteOperation'
import { startScheduledSaves, pendingSavesSettled } from '../app/pendingSaves'
import { testReadModelReader } from './readModelTestClient'
import { nodeTestIndex, testReadModelDb } from './readModelTestDb'
import { objectAssetRelativeDirs } from '../domain/objectAssetPaths'
import { slashPath } from '../domain/vaultPathIdentity'

export type SpikeChat = { remoteId: string; title: string; updatedAt: string; path: string; archived?: boolean; sourceIds?: string[]; context?: { projectId?: string }; messageText?: string }

/**
 * A temporary vault on disk, with the real write queue and its real file ops (R11, move-no-replace),
 * and a real SQLite index that lags behind the disk until `indexCaughtUp`, as the device index does.
 */
export async function deleteTestVault() {
  const root = await mkdtemp(join(tmpdir(), 'poutine-delete-spike-'))
  const index = nodeTestIndex()
  const reader = testReadModelReader(index)
  const dirty = new Set<string>()
  const state = { partialOn: null as ((op: VaultFileOp) => boolean) | null, failOn: null as ((op: VaultFileOp) => boolean) | null, indexAnswers: true, jobs: 0, currentUserId: '', mirrorProjects: new Set<string>() }
  const queue = createVaultWriteQueue({
    onCommitHealth: () => undefined,
    readText: async (path) => readFile(join(root, path), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    }),
    readBytes: (path) => readVaultQueueFileBytes(root, path),
    apply: async (op) => {
      if (op.type === 'move' && state.partialOn?.(op)) {
        // What movePathNoReplaceSync leaves when it links the target but can't unlink the source.
        await mkdir(dirname(join(root, op.to)), { recursive: true })
        await link(join(root, op.from), join(root, op.to))
        throw new VaultOpPartialError([op.from, op.to], new Error('EPERM: planted unfinished move'))
      }
      if (state.failOn?.(op)) throw new Error(`EIO: planted failure on ${JSON.stringify(op)}`)
      await applyVaultQueueOp(root, op)
    },
    commit: async () => ({ committed: false }),
  }, { autoCommit: false })

  const chatFile = (id: string) => `chat/${id}.json`
  const kindOfPath = (path: string) => objectKinds.find((kind) => {
    const id = path.split('/').pop()?.replace(/\.[^.]+$/u, '') ?? ''
    return objectRelativePath(kind, id) === path
  })
  const read = (path: string) => readFile(join(root, path), 'utf8')
  const exists = (path: string) => stat(join(root, path)).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return false
    throw error
  })

  function applyToIndex(paths: readonly string[]) {
    return (async () => {
      const objects: WorkspaceObject[] = []
      const chats: SpikeChat[] = []
      const deletedPaths: string[] = []
      for (const path of paths) {
        if (path.startsWith('chat/') && path.endsWith('.jsonl')) continue
        if (!(await exists(path))) {
          deletedPaths.push(path)
          continue
        }
        if (path.startsWith('chat/')) {
          chats.push(JSON.parse(await read(path)) as SpikeChat)
          continue
        }
        const kind = kindOfPath(path)
        if (kind) objects.push(parseWorkspaceObjectForKind(await read(path), kind))
      }
      index.indexWorkspaceDelta({ root: '', objects, deletedPaths, chats: chats })
    })()
  }

  /** Writes the object's file; the index holds it after the next catch-up. */
  async function write(kind: ObjectKind, object: WorkspaceObject) {
    const path = objectRelativePath(kind, (object as { id: string }).id)
    await queue.write({ path, content: serializeWorkspaceObject(kind, object, { preserveUnknownFrom: null }) })
    dirty.add(path)
    return path
  }

  async function catchUp() {
    await applyToIndex([...dirty])
    dirty.clear()
  }

  async function put(kind: ObjectKind, ...objects: WorkspaceObject[]) {
    for (const object of objects) await write(kind, object)
    await catchUp()
  }

  async function putChat(chat: Omit<SpikeChat, 'path' | 'updatedAt'>) {
    const path = chatFile(chat.remoteId)
    await queue.write({ path, content: JSON.stringify({ ...chat, path, updatedAt: '2026-06-01T12:00:00.000Z' }) })
    await queue.write({ path: path.replace(/\.json$/u, '.jsonl'), content: `${JSON.stringify({ role: 'user', content: chat.messageText ?? '' })}\n` })
    dirty.add(path)
    await catchUp()
  }

  const readLinker = async (kind: string, id: string): Promise<LinkerFile> => {
    const path = kind === 'chat' ? chatFile(id) : objectRelativePath(kind, id)
    let text: string
    try {
      if (!(await exists(path))) return { status: 'absent' }
      text = await read(path)
    } catch {
      return { status: 'unreadable' }
    }
    try {
      if (kind === 'chat') {
        const chat = JSON.parse(text) as SpikeChat
        return { status: 'present', title: chat.title, archived: chat.archived === true }
      }
      const record = parseWorkspaceObjectForKind(text, kind as ObjectKind) as unknown as Record<string, unknown>
      const title = String(record.name || record.title || record.id)
      return { status: 'present', title, archived: record.archived === true, ...(typeof record.chatId === 'string' ? { chatId: record.chatId } : {}) }
    } catch {
      return { status: 'unreadable' }
    }
  }

  const gatePorts: DeleteGatePorts = {
    settleWrites: async () => {
      startScheduledSaves()
      await pendingSavesSettled()
    },
    indexCaughtUp: async () => {
      if (!state.indexAnswers) return false
      await catchUp()
      return true
    },
    blockingRefs: (ids) => reader.query('deleteBlockingRefs', { ids }),
    readLinker,
    otherHolders: async (targets: readonly DeleteTarget[]) => {
      const holders: DeleteHolder[] = []
      for (const target of targets) {
        if (target.kind === 'person' && target.id === state.currentUserId) holders.push({ id: target.id, reason: 'It\'s set as you on this device.' })
        if (target.kind === 'project' && state.mirrorProjects.has(target.id)) holders.push({ id: target.id, reason: 'A tracker mirror files tasks under it.' })
      }
      return holders
    },
  }

  const operationPorts: DeleteOperationPorts = {
    batch: async (ops) => {
      state.jobs += 1
      const result = await queue.batch(ops)
      return result.ok ? { ok: true } : { ok: false, reason: result.reason, failedOp: result.failedOp }
    },
    exists,
    readText: (path) => read(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    }),
    listTrashFolders: async () => (await readdir(join(root, deleteOperationTrashRoot)).catch(() => [])),
    listHeldFiles: async (trashDir) => {
      const entries = await readdir(join(root, trashDir, 'moved'), { recursive: true, withFileTypes: true }).catch(() => [])
      return entries.filter((entry) => entry.isFile()).map((entry) => slashPath(join(entry.parentPath, entry.name).slice(join(root, trashDir, 'moved').length + 1)))
    },
    reindex: applyToIndex,
  }

  /** What the operation takes for an object: its file and its asset folders. */
  const member = (kind: ObjectKind, id: string, title = id): DeleteMemberInput => ({ kind, id, title, files: [objectRelativePath(kind, id)], assets: objectAssetRelativeDirs(kind, id) })
  const chatMember = (id: string, title = id): DeleteMemberInput => ({ kind: 'chat', id, title, files: [chatFile(id), chatFile(id).replace(/\.json$/u, '.jsonl')], assets: [] })

  /** Every file below the vault, with its bytes, for byte-exact comparisons. The trash is left out. */
  async function snapshot(): Promise<Record<string, string>> {
    const files: Record<string, string> = {}
    const walk = async (dir: string) => {
      for (const entry of await readdir(join(root, dir), { withFileTypes: true }).catch(() => [])) {
        const path = dir ? `${dir}/${entry.name}` : entry.name
        if (path === deleteOperationTrashRoot || path === '.poutine') continue
        if (entry.isDirectory()) await walk(path)
        else files[path] = (await readFile(join(root, path))).toString('base64')
      }
    }
    await walk('')
    return files
  }

  async function writeAsset(path: string, bytes: Uint8Array) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), bytes)
  }

  return {
    root, index, reader, db: testReadModelDb(index), queue, state, gatePorts, operationPorts, put, putChat, write, catchUp, read, exists, member, chatMember, snapshot, writeAsset, applyToIndex,
    trashFolders: operationPorts.listTrashFolders,
    cleanup: () => rm(root, { recursive: true, force: true }),
  }
}
