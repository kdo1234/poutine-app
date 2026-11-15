import { readIntakeBytes } from '../../domain/fileIntake'
import { isMissingFileError } from '../../domain/errorText/errorCore'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { parseWorkspaceObjectForKind } from '../../domain/objectYaml'
import { sha256Hex, sourceAssetRoot } from '../../domain/sources'
import { sourcePagePaths, sourcePagesOf, sourceShownFilePath } from '../../domain/sourcePages'
import type { SourceRecord } from '../../domain/types'
import { joinVaultPath, pathBaseName } from '../../domain/vaultPathIdentity'
import { platformApi, corePlatformApi } from '../../platform/platformApi'
import type { ChatAttachmentPage } from '../chatAttachmentResolver'
import type { ChatAttachmentRef } from '../../services/chatAttachmentRef'
import { logRuntimeError } from '../../services/logger'
import { readVaultTextIfPresent } from '../../services/vaultFileRead'
import { vaultWriteCoordinatorFor } from '../../services/vaultWriteCoordinatorRegistry'
import { capturedSaveRequest, saveCapturedFiles } from '../captureSourceActions'
import { trackedSave } from '../pendingSaves'
import { throwIfMutationFailed, saveObjectMutationRequest, type ObjectMutationReport, type SaveManyRequest } from '../objectMutationCoordinator'

/**
 * Where a chat's files live (sources replace attachments): each sent file becomes a source
 * with `chatId` set to its chat (so the chat delete, D5, owns it unless something else
 * references it) and its bytes at `assets/<id>/<fileName>`; the chat itself keeps only the
 * {@link ChatAttachmentRef}. `read` is how a reopened chat and the model request get the bytes
 * back: null means the file is gone from the vault (deleted, or not synced to this device yet).
 */
export type ChatSourceStore = {
  /** Captures the file as a source linked to `chatId` (never deduped) and returns the id and stored name the chat keeps. Throws the refusal's reason. */
  store(file: File, name: string, chatId: string): Promise<Pick<ChatAttachmentRef, 'sourceId' | 'fileName' | 'mimeType' | 'byteSize'>>
  read(ref: Pick<ChatAttachmentRef, 'sourceId' | 'fileName'>): Promise<Uint8Array | null>
  /**
   * Locate… (design §5, Mac): points a missing file at a file the person chose. The file
   * passes the same intake checks as a new one (size, type, name) and its bytes become the asset
   * the source already names, so the message keeps its id. Throws the refusal's reason.
   */
  relink(ref: Pick<ChatAttachmentRef, 'sourceId' | 'fileName'>, file: File): Promise<void>
  /** Whether the file is in the vault, without reading it; true when that can't be told (READ-2). */
  exists(ref: Pick<ChatAttachmentRef, 'sourceId' | 'fileName'>): Promise<boolean>
}

export type ChatSourceStoreDeps = {
  vaultPath: string
  saveMany: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  readBinaryFile?: (path: string) => Promise<ArrayBuffer | Uint8Array>
}

function assetPath(vaultPath: string, ref: Pick<ChatAttachmentRef, 'sourceId' | 'fileName'>) {
  return joinVaultPath(vaultPath, joinVaultPath(sourceAssetRoot(ref.sourceId), ref.fileName))
}

async function readSource(vaultPath: string, sourceId: string): Promise<SourceRecord | null> {
  const text = await readVaultTextIfPresent(joinVaultPath(vaultPath, vaultPathForObject('source', sourceId)))
  return text === null ? null : parseWorkspaceObjectForKind(text, 'source') as SourceRecord
}

export function chatSourceStore(deps: ChatSourceStoreDeps): ChatSourceStore {
  return {
    // Tracked (E12): the file is read and its asset written before the record save is dispatched; a quit waits for all of it.
    store: trackedSave(async (file, name, chatId) => {
      // Read through the intake owner, which checked this file when it was added.
      const intake = await readIntakeBytes(file, 'chat')
      if (!intake.ok) throw new Error(intake.message)
      const outcome = await saveCapturedFiles({
        vaultPath: deps.vaultPath,
        origin: 'chat',
        links: { chatId },
        save: async (items) => throwIfMutationFailed(await deps.saveMany(capturedSaveRequest('orchestrator', items))),
      }, [{ name, bytes: intake.bytes }])
      const saved = outcome.saved[0]
      if (!saved) throw new Error(outcome.refusals[0] ?? `“${name}” couldn't be stored.`)
      const { source } = saved
      return { sourceId: source.id, fileName: pathBaseName(sourceShownFilePath(source)) || name, mimeType: source.mimeType ?? '', byteSize: source.byteSize ?? intake.byteSize }
    }),
    async relink(ref, file) {
      const intake = await readIntakeBytes(file, 'chat')
      if (!intake.ok) throw new Error(intake.message)
      const path = assetPath(deps.vaultPath, ref)
      const previous = await readSource(deps.vaultPath, ref.sourceId)
      if (!previous) throw new Error('This source is gone from the vault, so a file can\'t be located for it.')
      // The asset keeps the path the source names (no rename); its size, type and hash follow the new bytes.
      const record: SourceRecord = { ...previous, mimeType: intake.mediaType.mime, byteSize: intake.byteSize, contentHash: await sha256Hex(intake.bytes) }
      await vaultWriteCoordinatorFor(deps.vaultPath).writeVaultFile(deps.vaultPath, path, intake.bytes)
      throwIfMutationFailed(await deps.saveMany({ source: 'orchestrator', mutations: [saveObjectMutationRequest({ kind: 'source', object: record, previous })] }))
    },
    read: (ref) => readChatSourceFile(deps.vaultPath, ref, deps.readBinaryFile),
    async exists(ref) {
      const api = platformApi()
      if (!api?.fileExists) return true
      return api.fileExists(assetPath(deps.vaultPath, ref)).catch((error: unknown) => { logRuntimeError('vault.source_exists_failed', error); return true })
    },
  }
}

/** A chat file's bytes from the vault, or null when the file is gone (or unreadable here). */
export async function readChatSourceFile(
  vaultPath: string,
  ref: Pick<ChatAttachmentRef, 'sourceId' | 'fileName'>,
  readBinaryFile?: (path: string) => Promise<ArrayBuffer | Uint8Array>,
): Promise<Uint8Array | null> {
  const reader = readBinaryFile ?? corePlatformApi()?.readBinaryFile.bind(platformApi())
  if (!reader) return null
  try {
    return new Uint8Array(await reader(assetPath(vaultPath, ref)))
  } catch (error) {
    logRuntimeError('vault.source_read_failed', error)
    return null
  }
}

/** The text extracted from a chat's source (its sidecar, else the record's own text), or null while there is none. */
export async function readChatSourceText(vaultPath: string, sourceId: string): Promise<string | null> {
  const source = await readSource(vaultPath, sourceId)
  if (!source || (source.extractionStatus !== 'extracted' && source.extractionStatus !== 'partial')) return null
  const sidecar = source.extractedTextPath?.trim()
  const read = corePlatformApi()?.readFile
  if (sidecar && read) {
    try {
      const text = await read(joinVaultPath(vaultPath, sidecar))
      if (text.trim()) return text
    } catch (error) {
      logRuntimeError('chat.source_text_read_failed', error)
    }
  }
  return source.readableText.trim() ? source.readableText : null
}

/** The pages of a chat's image source for the model request, or null when the source has none (not an image source, or gone). Each page reads its stored `<pageId>.md` and its JPEG on demand. */
export async function readChatSourcePages(vaultPath: string, sourceId: string, readers: { readBinaryFile?: (path: string) => Promise<ArrayBuffer | Uint8Array>; readFile?: (path: string) => Promise<string> } = {}): Promise<ChatAttachmentPage[] | null> {
  let source: SourceRecord | null
  try {
    source = await readSource(vaultPath, sourceId)
  } catch (error) {
    // The record can't be read here: the request reads the one file the attachment names instead (READ-2).
    logRuntimeError('chat.source_text_read_failed', error)
    return null
  }
  if (source?.mediaType !== 'image') return null
  const pages = sourcePagesOf(source)
  if (pages.length === 0) return null
  return pages.map((page) => {
    const paths = sourcePagePaths(sourceId, page.id)
    return {
      id: page.id,
      readText: async () => {
        const read = readers.readFile ?? corePlatformApi()?.readFile
        if (!read) return null
        try {
          const text = await read(joinVaultPath(vaultPath, paths.text))
          return text.trim() ? text : null
        } catch (error) {
          // No `<pageId>.md` yet is the normal state of a page waiting for text; the request then reads the image.
          if (!isMissingFileError(error)) logRuntimeError('chat.source_text_read_failed', error)
          return null
        }
      },
      readImage: () => readChatSourceFile(vaultPath, { sourceId, fileName: pathBaseName(paths.image) }, readers.readBinaryFile),
    }
  })
}

/** Takes a source out of its deleted chat: it stays (something else references it) and loses only its `chatId`. */
export async function releaseSourceFromChat(deps: Pick<ChatSourceStoreDeps, 'vaultPath' | 'saveMany'>, sourceId: string): Promise<void> {
  const previous = await readSource(deps.vaultPath, sourceId)
  if (!previous?.chatId) return
  const { chatId: _chatId, ...record } = previous
  void _chatId
  throwIfMutationFailed(await deps.saveMany({ source: 'orchestrator', mutations: [saveObjectMutationRequest({ kind: 'source', object: record, previous })] }))
}
