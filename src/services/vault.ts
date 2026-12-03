import { parseWorkspaceObjectForKind } from '../domain/objectYaml'
import { isMissingFileError } from '../domain/errorText/errorCore'
import { objectSchemas, vaultPathForObject } from '../domain/objectSchemas'
import { isObjectFileInSubfolder, isObjectFolderNoteFile, objectSubfolderFileMessage, objectCopyFromPath, objectFileIdentityError, objectIdFromPath, unnamedObjectFileMessage } from '../domain/objectStorage'
import { assertNoYamlHeader } from '../domain/tomlReader'
import { inboxProjectId, inboxProjectRecord } from '../domain/inboxProject'
import type { ObjectKind, ProjectRecord, SessionDocument, WorkspaceObject } from '../domain/types'
import { platformApi } from '../platform/platformApi'
import { forgetObjectBase, recordObjectBase, recordObjectBaseIfAbsent, recordObservedDiskText } from './vaultObjectBaseRevisions'
import { readVaultFile, unreadableFileError } from './vaultFileRead'
import { objectAssetRelativeDirs } from '../domain/objectAssetPaths'
import { VaultObjectExistsError } from './vaultSaveErrors'
import { attributionArgs, type VaultWriteAttribution } from './vaultWritePrecondition'
import { saveObjectThroughBoundary, type SaveObjectOptions } from './vaultSaveBoundary'
import { conflictInboxRelativePath, recordObjectCopyConflicts, type ObjectCopyFile } from './localSaveConflictInbox'
import { errorMessageOr } from '../domain/errors.ts'
import { slashPath, joinVaultPath } from '../domain/vaultPathIdentity'
import { trimTrailingSlashes } from '../domain/trailingTrim'
import { nowDate } from '../domain/dateKeys'

export interface VaultLoadResult {
  root: string
  sessions: SessionDocument[]
  objects: WorkspaceObject[]
  errors: Array<{ path: string; message: string }>
}

export interface VaultFileLoadResult {
  root: string
  sessions: SessionDocument[]
  objects: WorkspaceObject[]
  /** `cause` says whether the file could not be read (absent or unreadable) or was read but did not parse. */
  /** `absent`: a read the platform's own code says found no file (isMissingFileError). */
  errors: Array<{ path: string; message: string; cause?: 'read' | 'parse'; absent?: true }>
  invalidWorkspacePaths: string[]
}

const nonWorkspaceVaultDirectories = new Set(['settings', 'eval-configs', 'pairs', 'evals', 'model-comparisons', 'runs', '.poutine'])
const workspaceObjectDirectories = new Set<string>(Object.values(objectSchemas).map((schema) => schema.vaultDirectory))

// On iOS, the native plugin returns paths with a /private prefix (e.g. /private/var/mobile/...)
// while the vault root is stored without it (e.g. /var/mobile/...). Strip the prefix so that
// path comparisons work correctly across both representations.
function normalizeIosPath(p: string) {
  return p.startsWith('/private/') ? p.slice('/private'.length) : p
}

export function vaultRelativePath(root: string, path: string) {
  const prefix = `${normalizeIosPath(trimTrailingSlashes(slashPath(root)))}/`
  const normalizedPath = normalizeIosPath(slashPath(path))
  return normalizedPath.startsWith(prefix) ? normalizedPath.slice(prefix.length) : normalizedPath.replace(/^\/+/, '')
}

/**
 * Makes sure the system Inbox project exists (run before every full reindex).
 *
 * - Created only when the platform confirms the file is absent, and then
 *   create-if-absent through the save boundary, so a file that appears in the
 *   meantime is never replaced.
 * - The ownerId backfill goes through the save boundary too (compare-before-write,
 *   unknown fields kept).
 * - A file that can't be read or parsed is reported (thrown) and left alone:
 *   an unknown answer never recreates or overwrites the Inbox (READ-2, STORE-4).
 */
export async function ensureInboxProject(root: string, currentUserId?: string) {
  const api = platformApi()
  if (!api?.readFile || (!api.writeFile && !api.writeFileIfUnchanged)) return null
  const relativePath = vaultPathForObject('project', inboxProjectId)
  const path = joinVaultPath(root, relativePath)
  const read = await readVaultFile(path)
  if (read.status === 'unreadable') throw unreadableFileError(relativePath, read.message)
  if (read.status === 'absent') {
    try {
      const saved = await saveObjectThroughBoundary(root, 'project', inboxProjectRecord(undefined, currentUserId), { createOnly: true })
      return { path, created: true, content: saved.content }
    } catch (error) {
      if (error instanceof VaultObjectExistsError) return { path, created: false }
      throw error
    }
  }
  if (!currentUserId || read.text.includes('ownerId =')) return { path, created: false }
  // Throws on a file that does not parse: reported by the caller, file untouched.
  const parsed = parseWorkspaceObjectForKind(read.text, 'project') as ProjectRecord
  if (parsed.ownerId) return { path, created: false }
  recordObjectBase(path, read.text)
  const saved = await saveObjectThroughBoundary(root, 'project', { ...parsed, ownerId: currentUserId, updatedAt: nowDate().toISOString() })
  return { path, created: false, updated: true, content: saved.content }
}

export function isWorkspaceVaultContentPath(root: string, path: string) {
  const relativePath = vaultRelativePath(root, path)
  const topLevelDirectory = relativePath.split('/')[0] ?? ''
  return !nonWorkspaceVaultDirectories.has(topLevelDirectory)
}

/** True when `path` is a candidate workspace OBJECT file (`<objectDir>/<name>.toml|.md`), i.e.
 *  something `loadVaultFiles` reads: an object's own file, or a copy of one it sends to the
 *  conflict inbox (SD2). Used to decide whether a set of changed paths can be reindexed
 *  scoped (vs a full reload). */
export function isWorkspaceObjectContentPath(root: string, path: string): boolean {
  return workspaceObjectPathKind(root, path) !== null
}

function workspaceObjectPathKind(root: string, path: string): ObjectKind | null {
  const relativePath = vaultRelativePath(root, path)
  const [topLevelDirectory = '', fileName = ''] = relativePath.split('/')
  if (!workspaceObjectDirectories.has(topLevelDirectory) || !fileName) return null
  if (!fileName.endsWith('.toml') && !fileName.endsWith('.md')) return null
  if (isObjectFolderNoteFile(fileName)) return null
  return Object.values(objectSchemas).find((schema) => schema.vaultDirectory === topLevelDirectory)?.kind ?? null
}

type ObjectFileRead =
  | { type: 'object'; value: WorkspaceObject; path: string }
  | { type: 'copy'; copy: ObjectCopyFile }
  | null

/**
 * One candidate object file, by the identity rule (SD2, `objectIdFromPath`): an object's own
 * file is read and parsed, and must hold the id it is named by (else it throws); a copy of
 * one (`task_a 2.toml`) is returned unread for the conflict inbox; any other name throws
 * (reported, never loaded); a path outside the object directories, or a note about the folder
 * or hidden file in one (`isObjectFolderNoteFile`), is null.
 * `onRead` runs once the file was read (before it is parsed).
 */
async function readObjectFile(root: string, path: string, readFile: (path: string) => Promise<string | undefined>, onRead?: () => void): Promise<ObjectFileRead> {
  const relativePath = vaultRelativePath(root, path)
  if (isObjectFileInSubfolder(relativePath)) throw new Error(objectSubfolderFileMessage(relativePath))
  const kind = workspaceObjectPathKind(root, path)
  if (!kind) return null
  if (!objectIdFromPath(relativePath)) {
    const copy = objectCopyFromPath(relativePath)
    if (copy) return { type: 'copy', copy: { kind: copy.kind, objectId: copy.id, copyPath: relativePath } }
    // An Obsidian `---` note dropped in a kind folder is refused as one (D11).
    const raw = relativePath.endsWith('.md') ? await readFile(path) : undefined
    onRead?.()
    if (raw !== undefined) assertNoYamlHeader(raw)
    throw new Error(unnamedObjectFileMessage(relativePath))
  }
  const raw = await readFile(path)
  onRead?.()
  const value = parseWorkspaceObjectForKind(raw ?? '', kind)
  const identityError = objectFileIdentityError(relativePath, value.id)
  if (identityError) throw new Error(identityError)
  if (raw !== undefined) {
    recordObjectBaseIfAbsent(path, raw)
    recordObservedDiskText(path, raw)
  }
  return { type: 'object', value, path }
}

/** The loaded objects; the copies go to the conflict inbox (a failure to record them is an error). */
async function settleObjectFileReads(root: string, loaded: readonly ObjectFileRead[], errors: Array<{ path: string; message: string }>) {
  const copies = loaded.flatMap((entry) => entry?.type === 'copy' ? [entry.copy] : [])
  await recordObjectCopyConflicts(root, copies).catch((error: unknown) => {
    errors.push({ path: joinVaultPath(root, conflictInboxRelativePath), message: errorMessageOr(error, 'Unable to record copies in the conflict inbox.') })
  })
  return loaded.flatMap((entry) => entry?.type === 'object' ? [entry.value] : [])
}

export async function loadFullVaultForReindex(root: string, currentUserId?: string): Promise<VaultLoadResult> {
  const api = platformApi()
  if (!api?.listMarkdown) {
    return { root, sessions: [], objects: [], errors: [{ path: root, message: 'Vault API is unavailable.' }] }
  }

  const errors: VaultLoadResult['errors'] = []
  await ensureInboxProject(root, currentUserId).catch((error) => {
    errors.push({
      path: joinVaultPath(root, vaultPathForObject('project', inboxProjectId)),
      message: errorMessageOr(error, 'Unable to create Inbox project.'),
    })
  })
  const files = (await api.listMarkdown(root)).filter((file) => isWorkspaceVaultContentPath(root, file.path))
  const readFile = async (path: string) => api.readFile?.(path)
  const loaded = await Promise.all(
    files.map(async (file) => {
      try {
        return await readObjectFile(root, file.path, readFile)
      } catch (error) {
        errors.push({ path: slashPath(file.path), message: errorMessageOr(error, 'Unable to read vault file.') })
        return null
      }
    }),
  )

  return { root, sessions: [], objects: await settleObjectFileReads(root, loaded, errors), errors }
}

export async function loadVaultFiles(root: string, paths: string[]): Promise<VaultFileLoadResult> {
  const api = platformApi()
  if (!api?.readFile) {
    return { root, sessions: [], objects: [], errors: [{ path: root, message: 'Vault API is unavailable.' }], invalidWorkspacePaths: [] }
  }

  const uniquePaths = [...new Set(paths)].filter((path) => isWorkspaceVaultContentPath(root, path))
  const errors: VaultFileLoadResult['errors'] = []
  const invalidWorkspacePaths: string[] = []
  const readFile = async (path: string) => api.readFile?.(path)
  const loaded = await Promise.all(uniquePaths.map(async (path) => {
    let cause: 'read' | 'parse' = 'read'
    try {
      return await readObjectFile(root, path, readFile, () => { cause = 'parse' })
    } catch (error) {
      errors.push({ path, message: errorMessageOr(error, 'Unable to read vault file.'), cause, ...(cause === 'read' && isMissingFileError(error) ? { absent: true as const } : {}) })
      invalidWorkspacePaths.push(path)
      return null
    }
  }))

  return { root, sessions: [], objects: await settleObjectFileReads(root, loaded, errors), errors, invalidWorkspacePaths }
}

export async function saveWorkspaceObject(root: string, kind: ObjectKind, object: WorkspaceObject, options: SaveObjectOptions = {}) {
  return saveObjectThroughBoundary(root, kind, object, options)
}

/** Deletes the object's file with no undo: a routine prune, which only ever removes a kind with no asset folders. Every user delete is a delete operation (src/app/objectDeleteOperation.ts). */
export async function deleteWorkspaceObject(root: string, kind: ObjectKind, id: string, attribution: VaultWriteAttribution = {}) {
  const api = platformApi()
  if (!api?.deleteFile) throw new Error('Vault API is unavailable.')
  const relativePath = vaultPathForObject(kind, id)
  const path = joinVaultPath(root, relativePath)
  if (objectAssetRelativeDirs(kind, id).length > 0) throw new Error(`A delete with no undo takes no asset folders: ${relativePath}.`)
  await api.deleteFile(path, ...attributionArgs(attribution))
  forgetObjectBase(path)
  return { path }
}

export async function moveVaultPath(root: string, oldRelativePath: string, newRelativePath: string) {
  const api = platformApi()
  if (!api?.moveFile) throw new Error('Vault API does not support path moves.')
  const oldPath = joinVaultPath(root, oldRelativePath.replace(/^\/+/, ''))
  const newPath = joinVaultPath(root, newRelativePath.replace(/^\/+/, ''))
  await api.moveFile(oldPath, newPath)
  forgetObjectBase(oldPath)
  forgetObjectBase(newPath)
  return { oldPath, newPath }
}
