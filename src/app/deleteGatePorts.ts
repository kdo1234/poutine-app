import { inboxProjectId } from '../domain/inboxProject'
import { objectSchemas } from '../domain/objectSchemas'
import { objectDisplayTitle } from '../domain/objectTitles'
import type { ObjectKind } from '../domain/types'
import { loadVaultChatMetadata } from '../services/chatVault'
import { awaitDeviceIndexWrites } from '../services/deviceIndexService'
import type { ObjectHydrationResult } from '../services/objectRepository'
import type { ReadModelReader } from '../services/readModel/client/types'
import { sourceLockedMessage, chatOwnerLock } from './chatSourceLock'
import type { DeleteGatePorts, DeleteHolder, DeleteTarget, LinkerFile } from './deleteGate'

function linkerFromHydration(result: ObjectHydrationResult): LinkerFile {
  if (result.status === 'missing' || (result.status === 'error' && result.absent)) return { status: 'absent' }
  if (result.status === 'error') return { status: 'unreadable' }
  const record = result.object
  const kind = result.kind
  return {
    status: 'present',
    title: objectDisplayTitle(kind, record),
    archived: record.archived === true,
    ...('chatId' in record && typeof record.chatId === 'string' ? { chatId: record.chatId } : {}),
  }
}

/** A kind whose records belong to a chat (an attachment's `chatId`): a kind fact, not a kind name. */
const kindHasChatId = (kind: string) => kind in objectSchemas && objectSchemas[kind as ObjectKind].fields.some((field) => field.key === 'chatId')

const kindHasMergedIds = (kind: string) => kind in objectSchemas && objectSchemas[kind as ObjectKind].fields.some((field) => field.key === 'mergedIds')

/** The check on the app's owners. `saveAllDirty` and `flushWrites`: `useObjectDraft`'s and the write coordinator's. */
export function appDeleteGatePorts(deps: {
  root: string
  reader: ReadModelReader | null | undefined
  saveAllDirty: () => Promise<void>
  flushWrites: () => Promise<void>
  loadObject: (kind: ObjectKind, id: string) => Promise<ObjectHydrationResult>
  currentUserId: () => Promise<string>
  mirroredProjectIds: () => Promise<ReadonlySet<string>>
  mergedIds: (kind: ObjectKind, id: string) => Promise<readonly string[]>
}): DeleteGatePorts {
  return {
    settleWrites: async () => {
      await deps.saveAllDirty()
      await deps.flushWrites()
    },
    indexCaughtUp: () => awaitDeviceIndexWrites(deps.root),
    blockingRefs: (ids) => {
      if (!deps.reader) throw new Error('Unable to check what links here right now.')
      return deps.reader.query('deleteBlockingRefs', { ids })
    },
    readLinker: async (kind, id): Promise<LinkerFile> => {
      if (kind === 'chat') {
        const chat = await loadVaultChatMetadata(deps.root, id)
        return chat ? { status: 'present', title: chat.title ?? id, archived: chat.archived === true } : { status: 'absent' }
      }
      return linkerFromHydration(await deps.loadObject(kind as ObjectKind, id))
    },
    otherHolders: async (targets: readonly DeleteTarget[]) => {
      const me = await deps.currentUserId()
      const mirrored = await deps.mirroredProjectIds()
      const holders: DeleteHolder[] = []
      for (const target of targets) {
        if (target.id === me) holders.push({ id: target.id, reason: 'It\'s set as you on this device.' })
        if (mirrored.has(target.id)) holders.push({ id: target.id, reason: 'A tracker mirror files tasks under it.' })
        if (target.id === inboxProjectId) holders.push({ id: target.id, reason: 'The Inbox always stays.' })
        if (kindHasChatId(target.kind)) {
          // A chat's attachment on another device is read-only with its chat (R11); one going with its permitted chat delete isn't refused.
          const read = await deps.loadObject(target.kind as ObjectKind, target.id)
          if (read.status === 'error') throw new Error(`Unable to read ${target.id}: ${read.error}`)
          const chatId = read.status === 'loaded' && 'chatId' in read.object && typeof read.object.chatId === 'string' ? read.object.chatId : undefined
          if (chatId && !targets.some((other) => other.kind === 'chat' && other.id === chatId)) {
            const name = await chatOwnerLock(deps.root, chatId)
            if (name !== null) holders.push({ id: target.id, reason: sourceLockedMessage(name) })
          }
        }
      }
      return holders
    },
    aliasIds: async (target) => kindHasMergedIds(target.kind) ? deps.mergedIds(target.kind as ObjectKind, target.id) : [],
  }
}
