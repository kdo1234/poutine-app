import { chatContinueFailedNotice, chatContinuedNotice, type AppNoticeInput } from '../../domain/appNotices'
import { createShortId } from '../../domain/ids'
import { objectAssetRelativeDirs } from '../../domain/objectAssetPaths'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { parseWorkspaceObjectForKind } from '../../domain/objectYaml'
import { sourceAssetRoot } from '../../domain/sources'
import { sourcePagePaths, sourcePagesOf } from '../../domain/sourcePages'
import type { SourceRecord } from '../../domain/types'
import { joinVaultPath, pathBaseName } from '../../domain/vaultPathIdentity'
import { corePlatformApi } from '../../platform/platformApi'
import { chatMessageAttachmentIds, copyVaultChatToNewChat, nextChatId } from '../../services/chatVault'
import { logRuntimeError } from '../../services/logger'
import { readVaultTextIfPresent } from '../../services/vaultFileRead'
import { vaultWriteCoordinatorFor } from '../../services/vaultWriteCoordinatorRegistry'
import { publishAppNotice } from '../appNoticeStore'
import { purgeDeleteOperationEntry, runDeleteOperation, type DeleteOperationPorts } from '../objectDeleteOperation'
import { saveObjectMutationRequest, throwIfMutationFailed, type ObjectMutationReport, type SaveManyRequest } from '../objectMutationCoordinator'
import { readChatSourceFile } from './chatSourceStore'

/**
 * Continue on this device: another device's chat becomes a new chat this device
 * owns, copied from the original's files. The original's two files keep their bytes. The sources
 * the original owns (`chatId` is the original) are copied, not shared, because deleting the
 * original takes the sources it owns with it and the copy must keep its own. A source of
 * another owner, or none, stays referenced by its id.
 */
export type ChatContinueDeps = {
  /** The source's record, every file of its asset folder (an image source: each page's `.jpg`, `.md` and `.ocr.json`) and extracted-text sidecar; null when the record or its main file is absent (the copy keeps the old id and its chip reads Missing). */
  readSource: (id: string) => Promise<{ record: SourceRecord; files: readonly SourceCopyFile[]; sidecarText?: string } | null>
  /** The files first, then the record, through the object mutation path; throws when either fails. */
  createSource: (record: SourceRecord, files: readonly SourceCopyFile[], sidecarText?: string) => Promise<void>
  deleteOperationPorts: DeleteOperationPorts
  root: string
  notify: (notice: AppNoticeInput) => void
  /** Copies the chat and returns the new id; the tests replace the vault. */
  copyChat?: typeof copyVaultChatToNewChat
  attachmentIds?: typeof chatMessageAttachmentIds
}

/** One file of a source's asset folder, by its name in the folder. */
export type SourceCopyFile = { fileName: string; bytes: Uint8Array }

/** The files a source copy carries: its one asset, or for an image source every page's image, text and OCR runs (the image is required, the other two are copied when present). Null when a required file is absent. */
export async function sourceCopyFiles(record: SourceRecord, read: (fileName: string) => Promise<Uint8Array | null>): Promise<SourceCopyFile[] | null> {
  if (record.mediaType !== 'image') {
    const fileName = pathBaseName(record.assetPath) || 'file'
    const bytes = await read(fileName)
    return bytes ? [{ fileName, bytes }] : null
  }
  const files: SourceCopyFile[] = []
  for (const page of sourcePagesOf(record)) {
    const paths = sourcePagePaths(record.id, page.id)
    const image = await read(pathBaseName(paths.image))
    if (!image) return null
    files.push({ fileName: pathBaseName(paths.image), bytes: image })
    for (const path of [paths.text, paths.runs]) {
      const bytes = await read(pathBaseName(path))
      if (bytes) files.push({ fileName: pathBaseName(path), bytes })
    }
  }
  return files
}

/** Takes the sources just made back out with no undo entry: `removeWithoutUndo` refuses asset folders, so the delete operation runs and its entry is purged at once. */
async function removeCopiedSources(deps: ChatContinueDeps, records: readonly SourceRecord[]) {
  if (records.length === 0) return
  const result = await runDeleteOperation(deps.deleteOperationPorts, {
    title: 'Continue',
    members: records.map((record) => ({
      kind: 'source',
      id: record.id,
      title: record.name,
      files: [vaultPathForObject('source', record.id)],
      assets: objectAssetRelativeDirs('source', record.id),
    })),
  })
  if (!result.ok) throw new Error(result.error)
  await purgeDeleteOperationEntry(deps.deleteOperationPorts, result.entry)
}

/** The owned source's copy for the new chat: its own id, asset folder and text sidecar. */
function copiedSource(record: SourceRecord, newChatId: string): SourceRecord {
  const id = createShortId('source')
  const fileName = pathBaseName(record.assetPath) || 'file'
  return {
    ...record,
    id,
    chatId: newChatId,
    // An image source has no `assetPath`: its page files keep their names in the copy's folder.
    ...(record.mediaType === 'image' ? {} : { assetPath: joinVaultPath(sourceAssetRoot(id), fileName) }),
    // The sidecar sits in the asset folder: it moves to the copy's folder under its own name.
    ...(record.extractedTextPath ? { extractedTextPath: record.extractedTextPath.replace(sourceAssetRoot(record.id), sourceAssetRoot(id)) } : {}),
  }
}

/** Returns the new chat's id, or null after the person was told why not. The caller switches to that thread. */
export async function continueChatOnThisDevice(deps: ChatContinueDeps, sourceId: string): Promise<string | null> {
  const created: SourceRecord[] = []
  try {
    const newId = nextChatId()
    const replaceIds = new Map<string, string>()
    for (const oldId of await (deps.attachmentIds ?? chatMessageAttachmentIds)(deps.root, sourceId)) {
      const source = await deps.readSource(oldId)
      // A source the original does not own stays referenced by its id.
      if (!source || source.record.chatId !== sourceId) continue
      const record = copiedSource(source.record, newId)
      await deps.createSource(record, source.files, source.sidecarText)
      created.push(record)
      replaceIds.set(oldId, record.id)
    }
    const { skippedLines } = await (deps.copyChat ?? copyVaultChatToNewChat)(deps.root, sourceId, replaceIds, newId)
    if (skippedLines > 0) deps.notify(chatContinuedNotice(skippedLines))
    return newId
  } catch (error) {
    logRuntimeError('chat.continue_failed', error)
    await removeCopiedSources(deps, created).catch((cleanupError: unknown) => logRuntimeError('chat.continue_cleanup_failed', cleanupError))
    deps.notify(chatContinueFailedNotice(error))
    return null
  }
}

export type AppChatContinueInput = {
  vaultPath: string
  saveMany: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  deleteOperationPorts: () => DeleteOperationPorts
}

/** The text sidecar of a source being copied, or undefined when it can't be read (the copy then re-extracts nothing and keeps its record's own text). */
async function readSidecar(vaultPath: string, relativePath: string): Promise<string | undefined> {
  try {
    return await corePlatformApi()?.readFile(joinVaultPath(vaultPath, relativePath))
  } catch (error) {
    logRuntimeError('chat.continue_sidecar_unreadable', error)
    return undefined
  }
}

/** The window's Continue: records and bytes through the vault, new sources through the object mutation path. */
export function appChatContinue(input: AppChatContinueInput): (sourceId: string) => Promise<string | null> {
  const deps: ChatContinueDeps = {
    root: input.vaultPath,
    deleteOperationPorts: input.deleteOperationPorts(),
    notify: (notice) => void publishAppNotice(notice),
    readSource: async (id) => {
      const text = await readVaultTextIfPresent(joinVaultPath(input.vaultPath, vaultPathForObject('source', id)))
      if (text === null) return null
      const record = parseWorkspaceObjectForKind(text, 'source') as SourceRecord
      const files = await sourceCopyFiles(record, (fileName) => readChatSourceFile(input.vaultPath, { sourceId: id, fileName }))
      if (!files) return null
      const sidecar = record.extractedTextPath?.trim()
      const sidecarText = sidecar ? await readSidecar(input.vaultPath, sidecar) : undefined
      return { record, files, ...(sidecarText ? { sidecarText } : {}) }
    },
    createSource: async (record, files, sidecarText) => {
      const writer = vaultWriteCoordinatorFor(input.vaultPath)
      const paths = files.map((file) => joinVaultPath(input.vaultPath, joinVaultPath(sourceAssetRoot(record.id), file.fileName)))
      for (const [index, file] of files.entries()) await writer.writeVaultFile(input.vaultPath, paths[index] as string, file.bytes)
      const sidecarPath = record.extractedTextPath && sidecarText ? joinVaultPath(input.vaultPath, record.extractedTextPath) : ''
      try {
        if (sidecarPath) await writer.writeVaultFile(input.vaultPath, sidecarPath, new TextEncoder().encode(sidecarText))
        throwIfMutationFailed(await input.saveMany({ source: 'orchestrator', mutations: [saveObjectMutationRequest({ kind: 'source', object: record, previous: undefined })] }))
      } catch (error) {
        for (const written of [...paths, sidecarPath]) {
          if (written) await writer.deleteVaultFile(input.vaultPath, written).catch((rollbackError: unknown) => logRuntimeError('chat_source.rollback_failed', rollbackError))
        }
        throw error
      }
    },
  }
  return (sourceId) => continueChatOnThisDevice(deps, sourceId)
}
