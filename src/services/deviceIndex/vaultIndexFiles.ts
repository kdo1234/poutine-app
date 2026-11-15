import { isObjectFileInSubfolder, isUnnamedObjectFile, objectSubfolderFileMessage, objectCopyFromPath, objectFileIdentityError, objectIdFromPath, objectRelativePath, unnamedObjectFileMessage } from '../../domain/objectStorage'
import { assertNoYamlHeader } from '../../domain/tomlReader'
import { objectKindFromFormat, parseWorkspaceObject, workspaceObjectFormatFromText } from '../../domain/objectYaml'
import type { WorkspaceObject } from '../../domain/types'
import { chatMessagesPath, chatMetadataListFromRecords, isCurrentChatFilePath, parseVaultMessageLine, vaultChatFileRecordFromText, type VaultChatMessage, type VaultChatFileRecord, type VaultChatMetadata } from '../chatVault'
import { isWorkspaceVaultContentPath, vaultRelativePath } from '../vault'
import { isContainedVaultPath, type VaultFileSource } from './platform'
import { chatSearchBodyFromVaultMessages } from '../../domain/chatSearch'
import { errorMessageOr } from '../../domain/errors'
import { joinVaultPath, slashPath } from '../../domain/vaultPathIdentity'
import { markdownTextLines } from '../../domain/markdownLineEndings'

/**
 * Reading a vault's files for indexing, on the device index's writer (STORE-2: rows come only
 * from file text on disk): the whole vault for a rebuild (the first build of a vault, the
 * explicit "Rebuild index"), or just the paths a write, a sync or a catch-up reported. Nothing
 * here watches the vault (STORE-11): the caller names what changed. The files come through the
 * owner's `VaultFileSource` (node:fs on the desktop, native reads on iOS).
 */

export type VaultIndexReadError = { path: string; message: string }

/** A changed path as a sync or git reports it: vault-relative with `/`, `status` a git short status ("D": deleted). */
export type VaultIndexChange = { path: string; status: string }

export type VaultIndexData = {
  objects: WorkspaceObject[]
  chats: VaultChatMetadata[]
  errors: VaultIndexReadError[]
}

export type VaultIndexPathsData = VaultIndexData & {
  /** Vault-relative paths of removed files (their rows are deleted). */
  deletedPaths: string[]
}

/** What one vault file is to the index, by its path: an object (by the identity rule, SD2: a
 *  copy such as `task_a 2.toml` is nothing), a chat, or nothing it indexes. */
/** `unnamed`: a misnamed file in a kind's folder (`isUnnamedObjectFile`), read only to report it. */
type IndexedFileKind = 'object' | 'chat' | 'unnamed'

function indexedFileKind(root: string, path: string): IndexedFileKind | null {
  if (!isWorkspaceVaultContentPath(root, path)) return null
  if (path.toLowerCase().endsWith('.json') && isCurrentChatFilePath(path)) return 'chat'
  if (objectIdFromPath(path) !== null) return 'object'
  // A misnamed file in a kind's folder is reported, never left out of every list silently (D11).
  return isUnnamedObjectFile(path) || isObjectFileInSubfolder(vaultRelativePath(root, path)) ? 'unnamed' : null
}

type IndexedFile = { type: 'object'; object: WorkspaceObject } | { type: 'chat'; record: VaultChatFileRecord } | { type: 'none' }

/** The file's text as what the index takes from it (throws when it cannot be parsed). */
function parseIndexedFile(kind: IndexedFileKind, root: string, path: string, text: string): IndexedFile {
  if (kind === 'chat') return { type: 'chat', record: vaultChatFileRecordFromText(text, path) }
  if (kind === 'unnamed') {
    const relativePath = vaultRelativePath(root, path)
    if (isObjectFileInSubfolder(relativePath)) throw new Error(objectSubfolderFileMessage(relativePath))
    // An Obsidian `---` note is refused as one (D11).
    if (path.toLowerCase().endsWith('.md')) assertNoYamlHeader(text)
    throw new Error(unnamedObjectFileMessage(path))
  }
  if (objectKindFromFormat(workspaceObjectFormatFromText(text))) {
    const object = parseWorkspaceObject(text)
    // SD2: a row's path is the object's own file (`vaultPathForObject`), so a file holding
    // another id would write its text into that object's row.
    const identityError = objectFileIdentityError(path, object.id)
    if (identityError) throw new Error(identityError)
    return { type: 'object', object }
  }
  const extension = path.slice(path.lastIndexOf('.')).toLowerCase()
  if (extension === '.md' || extension === '.toml') throw new Error('Unsupported object format.')
  return { type: 'none' }
}

/** A chat's text for search, from its messages file: a torn or malformed line is skipped, never a reason to lose the row (READ-2 applies to writes, not to a search index). */
function chatMessageTextFromFile(source: VaultFileSource, root: string, jsonPath: string): string {
  const read = source.read(chatMessagesPath(jsonPath), root)
  if ('missing' in read || 'error' in read) return ''
  const messages: VaultChatMessage[] = []
  for (const [index, line] of markdownTextLines(read.text).entries()) {
    if (!line.trim()) continue
    try {
      messages.push(parseVaultMessageLine(line, index + 1))
    } catch {
      // best-effort: this only reads text for the search index and writes nothing, so no data is lost; the chat's own reader reports the bad line (A6).
    }
  }
  return chatSearchBodyFromVaultMessages(messages)
}

/** Collects parsed files; `chats()` pairs the chat records read so far into chat metadata. */
class IndexedFileCollector {
  readonly objects: WorkspaceObject[] = []
  readonly chatRecords: VaultChatFileRecord[] = []
  readonly errors: VaultIndexReadError[] = []

  /** Reads and parses one candidate file; false when it is gone. */
  add(source: VaultFileSource, root: string, kind: IndexedFileKind, path: string, reportedPath = path): boolean {
    const read = source.read(path, root)
    if ('missing' in read) return false
    if ('error' in read) {
      this.errors.push({ path: reportedPath, message: read.error })
      return true
    }
    try {
      const file = parseIndexedFile(kind, root, path, read.text)
      if (file.type === 'object') this.objects.push(file.object)
      else if (file.type === 'chat') this.chatRecords.push({ ...file.record, messageText: chatMessageTextFromFile(source, root, path) })
    } catch (error) {
      this.errors.push({ path: reportedPath, message: errorMessageOr(error, 'Unable to read vault file.') })
    }
    return true
  }

  chats(): VaultChatMetadata[] {
    return chatMetadataListFromRecords(this.chatRecords)
  }
}

/** The files of the vault at `root` the index reads (objects and chats), absolute paths. */
function vaultIndexCandidates(source: VaultFileSource, root: string): Array<{ path: string; kind: IndexedFileKind }> {
  const candidates: Array<{ path: string; kind: IndexedFileKind }> = []
  for (const path of source.list(root)) {
    const kind = indexedFileKind(root, path)
    if (kind) candidates.push({ path, kind })
  }
  return candidates
}

/**
 * Every object and chat of the vault at `root` (a full scan: a rebuild, never a change
 * trigger), read `chunkSize` files at a time: `onChunk` takes each chunk's objects (the chunked
 * rebuild writes each in its own transaction); the result holds the chats (paired across every
 * chunk) and the read errors. Without `onChunk` the result holds every object.
 */
export function loadVaultIndexData(source: VaultFileSource, root: string, options: { chunkSize?: number; onChunk?: (objects: WorkspaceObject[]) => void } = {}): VaultIndexData {
  const collector = new IndexedFileCollector()
  const candidates = vaultIndexCandidates(source, root)
  const chunkSize = Math.max(1, options.chunkSize ?? candidates.length)
  for (let start = 0; start < candidates.length; start += chunkSize) {
    for (const { path, kind } of candidates.slice(start, start + chunkSize)) collector.add(source, root, kind, path)
    if (options.onChunk && collector.objects.length > 0) options.onChunk(collector.objects.splice(0))
  }
  return { objects: collector.objects, chats: collector.chats(), errors: collector.errors }
}

/**
 * The objects and chats at the changed `changes` of the vault at `root`, and the ones that
 * are gone. A path reported deleted, or missing on disk, is a deletion; a file that exists
 * but cannot be read is an error and keeps its rows (READ-2: unreadable is not absent).
 * A changed chat file is indexed as its own record. Rows are deleted by path, and a removed
 * copy of an object (SD2, `task_a 2.toml`) also re-reads the object's own file, so its row
 * holds that file's text whatever the copy did.
 */
export function loadVaultIndexPaths(source: VaultFileSource, root: string, changes: readonly VaultIndexChange[]): VaultIndexPathsData {
  const collector = new IndexedFileCollector()
  const deletedPaths: string[] = []
  const latest = new Map<string, string>()
  for (const change of changes) latest.set(slashPath(change.path).replace(/^\/+/u, ''), change.status)
  for (const [relativePath, status] of [...latest]) {
    const copy = status.startsWith('D') ? objectCopyFromPath(relativePath) : null
    const original = copy ? objectRelativePath(copy.kind, copy.id) : ''
    if (original && !latest.has(original)) latest.set(original, 'M')
    // A synced or crash-recovered .jsonl may arrive alone: its chat's row is read again.
    const chatJson = !status.startsWith('D') && relativePath.endsWith('.jsonl') ? relativePath.slice(0, -1) : ''
    if (chatJson && isCurrentChatFilePath(chatJson) && !latest.has(chatJson)) latest.set(chatJson, 'M')
  }
  for (const [relativePath, status] of latest) {
    // SEC-1: a reported path is vault-relative, with no `..` (never joined to the root otherwise).
    if (!isContainedVaultPath(relativePath)) continue
    if (status.startsWith('D')) {
      deletedPaths.push(relativePath)
      continue
    }
    const path = joinVaultPath(slashPath(root), slashPath(relativePath))
    const kind = indexedFileKind(root, path)
    if (!kind) continue
    if (!collector.add(source, root, kind, path, relativePath)) deletedPaths.push(relativePath)
  }
  return { objects: collector.objects, chats: collector.chats(), deletedPaths, errors: collector.errors }
}
