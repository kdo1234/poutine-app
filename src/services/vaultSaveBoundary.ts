import { contentRevision } from '../domain/contentRevision'
import { logRuntimeError } from './logger'
import { createdAtChangeError, identityChangeError, vaultPathForObject } from '../domain/objectSchemas'
import { markdownLineEnding, withLineEnding } from '../domain/markdownLineEndings'
import { parseWorkspaceObjectForKind, rawHoldsOtherFormat, serializeWorkspaceObjectForSave, UnparseableVaultFileError, type UnknownTomlSegments, type WorkspaceObjectSaveText } from '../domain/objectYaml'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import { platformApi } from '../platform/platformApi'
import { clearLocalSaveConflict, hasDroppedFieldsConflict, notifyVaultSaveConflict, recordDroppedFieldsConflict, recordLocalSaveConflict } from './localSaveConflictInbox'
import { forgetObjectBase, objectBaseFor, objectBaseKey, recordObjectBase } from './vaultObjectBaseRevisions'
import { VaultObjectExistsError, VaultSaveConflictError } from './vaultSaveErrors'
import { readVaultTextIfPresent } from './vaultFileRead'
import type { VaultConditionalWriteResult, VaultWriteAttribution, VaultWriteExpectedRevision } from './vaultWritePrecondition'
import { writeVaultTextIfUnchanged } from './vaultTextFileWrite'
import { assertReferenceFieldsHoldIds } from '../domain/referenceIntegrity'
import { assertNotPartialRowRecord } from './readModel/partialRowRecords'
import { joinVaultPath } from '../domain/vaultPathIdentity'

/**
 * The single write path for workspace object files (compare-before-write).
 *
 * 1. Read the file as it is now.
 * 2. If it no longer matches the base the in-app copy came from, three-way merge
 *    (base, in-app, disk); an unmergeable change leaves the file untouched and is
 *    recorded in the sync conflict inbox.
 * 3. Write with a precondition on the revision read in step 1 (atomic in the
 *    Electron main process), so a change landing between read and write is never
 *    overwritten — the save simply starts over from step 1.
 * Schema-unknown fields/tables in the replaced file are carried over verbatim.
 * A reference field that holds anything but an id of its referenced kind is refused
 * before the file is read (KIND-3, `src/domain/referenceIntegrity.ts`), and so is a
 * record built from a read-model row that leaves out fields of its kind
 * (`src/services/readModel/partialRowRecords.ts`, STORE-4).
 *
 * `fromDisk` (patch over disk): the object to write is derived from the file as it is
 * when the write runs, instead of being merged with it. Each attempt parses the file
 * read in step 1 and hands it to `fromDisk`; a change landing before the conditional
 * write makes it start over from the new file, so a concurrent edit (another window,
 * a sync) is never overwritten and never turns into a conflict. A file that can't be
 * parsed is never written over. For changes defined against the current object: a
 * review's schedule fields, a counter's increment, a migration's reset.
 */
export type SaveObjectOptions = VaultWriteAttribution & {
  /** Create-if-absent: fail with VaultObjectExistsError when the file exists. */
  createOnly?: boolean
  /**
   * The object to write, from the object on disk now (null: no file). Returning null or
   * the disk object itself writes nothing. Throw to refuse the write.
   */
  fromDisk?: (disk: WorkspaceObject | null) => WorkspaceObject | null
  /**
   * FR82: the vault-relative file (a clone's source) whose schema-unknown keys and comments a
   * new file starts with. Read only when the target file does not exist yet.
   */
  unknownFromPath?: string
}

const maxWriteAttempts = 3
const preferInAppPaths = new Set<string>()
const pathsWithRecordedConflicts = new Set<string>()
/** What the dropped-fields entry of a file keeps (by objectBaseKey): a later save that has nothing
 *  of its own to leave out records the entry again with fresh sides, so Restore never goes stale. */
const droppedByPath = new Map<string, UnknownTomlSegments>()

/** The file's text, or null when it does not exist. A file that exists but
 *  cannot be read throws unreadableFileError's error: an unknown answer must never
 *  turn into a create or an overwrite (READ-2). */
export const readExistingVaultText = readVaultTextIfPresent

/** One job of the vault's write queue in main on desktop, compare-before-write when it runs (STORE-9, READ-3). */
function writeIfUnchanged(path: string, content: string, expected: VaultWriteExpectedRevision, attribution: VaultWriteAttribution): Promise<VaultConditionalWriteResult> {
  return writeVaultTextIfUnchanged(path, content, expected, attribution)
}

function parseRevision(kind: ObjectKind, text: string): WorkspaceObject | null {
  try {
    return parseWorkspaceObjectForKind(text, kind)
  } catch (error) {
    logRuntimeError('vault.object_parse_failed', error)
    return null
  }
}

export async function saveObjectThroughBoundary(root: string, kind: ObjectKind, object: WorkspaceObject, options: SaveObjectOptions = {}) {
  // KIND-3: a reference field holds an id, never a name or a label; anything else is refused before any write.
  assertReferenceFieldsHoldIds(kind, object)
  assertNotPartialRowRecord(kind, object)
  const api = platformApi()
  if (!api?.writeFile && !api?.writeFileIfUnchanged) throw new Error('Vault API is unavailable.')
  const relativePath = vaultPathForObject(kind, object.id)
  const path = joinVaultPath(root, relativePath)
  const details = { kind, objectId: object.id, path: relativePath }
  const pathKey = objectBaseKey(path)
  const preferInApp = preferInAppPaths.has(pathKey)

  for (let attempt = 1; ; attempt += 1) {
    const current = await readExistingVaultText(path)
    if (options.createOnly && current !== null) {
      throw new VaultObjectExistsError(details, `Cannot create ${relativePath}: a ${kind} with this id already exists.`)
    }
    // Keep the file's own line endings (a CRLF note written on Windows or by an
    // external editor stays CRLF instead of being rewritten wholesale).
    const keepCrlf = current !== null && markdownLineEnding(current) === '\r\n'
    // Stryker disable next-line StringLiteral: equivalent — withLineEnding converts to CRLF for any ending other than LF
    const withFileLineEndings = (text: string) => (keepCrlf ? withLineEnding(text, '\r\n') : text)
    let target = object
    if (options.fromDisk) {
      // Never written over: a file this build can't parse (parseWorkspaceObjectForKind throws).
      const diskObject = current === null ? null : parseWorkspaceObjectForKind(current, kind)
      const patched = options.fromDisk(diskObject)
      if (patched === null || patched === diskObject) return { path, content: current ?? '' }
      target = patched
      if (target.id !== object.id) throw new Error(`Cannot save ${relativePath}: the patched object has another id (${target.id}).`)
      assertReferenceFieldsHoldIds(kind, target)
      assertNotPartialRowRecord(kind, target)
    }
    const seed = current === null && options.unknownFromPath ? await readExistingVaultText(joinVaultPath(root, options.unknownFromPath)) : null
    const base = objectBaseFor(path)
    // An edit keeps the createdAt it was based on (STORE-4). A merge may still pick the earliest
    // stamp when disk and the base already disagree; this only refuses the edit itself changing it.
    const basisText = options.fromDisk ? current : (base ?? null)
    if (basisText) {
      // A basis that does not parse is not skipped (fail closed, STORE-4). Two cases leave the
      // decision to the conflict flow below: the user chose to keep the in-app version, or the file
      // changed on disk, so the merge refuses it as a conflict.
      let basis: WorkspaceObject | null = null
      try {
        basis = parseWorkspaceObjectForKind(basisText, kind)
      } catch (error) {
        const conflictFlowDecides = preferInApp || (current !== null && current !== basisText)
        if (!conflictFlowDecides) throw new Error(`Cannot save ${relativePath}: the version this edit is based on does not parse (${error instanceof Error ? error.message : String(error)}).`, { cause: error })
      }
      if (basis) {
        const identityError = identityChangeError(basis, kind, options.fromDisk ? target : object)
        if (identityError) throw new Error(identityError)
        const createdAtError = createdAtChangeError(basis, options.fromDisk ? target : object)
        if (createdAtError) throw new Error(createdAtError)
      }
    }
    // A save writes the schema keys; what it leaves out goes to the conflict inbox (SD5, D4).
    const serialize = (value: WorkspaceObject, raw: string | null, earlierDropped?: UnknownTomlSegments): SaveSerialization => {
      const save = serializeWorkspaceObjectForSave(kind, value, { preserveUnknownFrom: raw, earlierDropped })
      return { object: value, raw, save: { ...save, text: withFileLineEndings(save.text), keptText: withFileLineEndings(save.keptText) } }
    }
    let localSave: SaveSerialization
    try {
      localSave = serialize(target, current ?? seed)
    } catch (error) {
      if (!(error instanceof UnparseableVaultFileError)) throw error
      // VF5: the file this save replaces does not parse. A clone seed is only a source of unknown
      // keys, and "keep the in-app version" was the user's choice; otherwise the file is never
      // overwritten and the in-app copy goes to the conflict inbox (READ-2, STORE-4).
      // The disk file does not parse, so it has no keys to keep: this text replaces nothing it can read.
      const plain = serialize(target, null)
      if (current !== null && !preferInApp) {
        const why = base !== undefined && current !== base ? 'changed on disk while it was being edited' : 'does not parse on disk'
        return refuseConflictingSave(root, details, { diskContent: current, localContent: plain.save.text, baseContent: base }, why)
      }
      localSave = plain
    }
    // Lens-data 9: a file in another format, with no recorded base, is never replaced: the merge below needs a base.
    if (current !== null && base === undefined && !preferInApp && !options.fromDisk && rawHoldsOtherFormat(kind, current)) {
      return refuseConflictingSave(root, details, { diskContent: current, localContent: localSave.save.text, baseContent: base }, 'is in a format this version does not read')
    }
    const localContent = localSave.save.text
    let written = localSave
    // A patch over disk is derived from the file it replaces: nothing to merge.
    if (!options.fromDisk && current !== null && base !== undefined && current !== base && current !== localContent) {
      const baseObject = parseRevision(kind, base)
      const diskObject = parseRevision(kind, current)
      // The merge code loads only when a file changed on disk under an edit (startup bundle budget).
      const merge = baseObject && diskObject
        ? (await import('../domain/objectThreeWayMerge')).mergeObjectRevisions(kind, baseObject, object, diskObject, { preferLocalOnConflict: preferInApp })
        : preferInApp ? { status: 'merged' as const, object } : { status: 'conflict' as const, fields: [] }
      if (merge.status === 'conflict') {
        const fields = merge.fields.length > 0 ? ` (${merge.fields.join(', ')})` : ''
        return refuseConflictingSave(root, details, { diskContent: current, localContent, baseContent: base }, `changed on disk while it was being edited${fields}`)
      }
      written = serialize(merge.object, diskObject ? current : null)
    }
    const content = written.save.text
    const result = await writeIfUnchanged(path, content, current === null ? null : contentRevision(current), options)
    if (result.ok) {
      // The base is the app's own view of the object (not the merged text): any
      // disk content the in-app copy has not picked up keeps being merged in.
      recordObjectBase(path, localContent)
      preferInAppPaths.delete(pathKey)
      // Stryker disable next-line ConditionalExpression: equivalent — clearing an inbox that has no entry for the path writes nothing
      if (pathsWithRecordedConflicts.delete(pathKey)) await clearLocalSaveConflict(root, relativePath).catch((error) => logRuntimeError('vault.conflict_clear_failed', error))
      // A clone's seed file still holds what the clone leaves out: only a replaced file's parts are recorded.
      if (current !== null) await recordDroppedFields(root, details, pathKey, written, serialize)
      return { path, content }
    }
    if (result.reason === 'exists' && options.createOnly) {
      throw new VaultObjectExistsError(details, `Cannot create ${relativePath}: a ${kind} with this id already exists.`)
    }
    if (attempt >= maxWriteAttempts) {
      throw new VaultSaveConflictError(details, `${relativePath} kept changing on disk while saving; the file was not overwritten.`)
    }
  }
}

type SaveSerialization = { object: WorkspaceObject; raw: string | null; save: WorkspaceObjectSaveText }

/**
 * After a save is written: what it left out of the file goes to the conflict inbox as a
 * dropped-fields entry (SD5, D4). A save with nothing of its own to leave out records the file's
 * open entry again with fresh sides (the file changed, so the old sides no longer match), unless
 * the entry was restored or discarded. When the inbox can't be written, the save says so with the
 * left-out text: never dropped silently (STORE-4).
 */
async function recordDroppedFields(
  root: string,
  details: { kind: ObjectKind; objectId: string; path: string },
  pathKey: string,
  written: SaveSerialization,
  serialize: (value: WorkspaceObject, raw: string | null, earlierDropped?: UnknownTomlSegments) => SaveSerialization,
) {
  let { save } = written
  if (save.droppedLines.length === 0) {
    const earlier = droppedByPath.get(pathKey)
    if (!earlier) return
    if (!(await hasDroppedFieldsConflict(root, details.path).catch((error: unknown) => { logRuntimeError('vault.dropped_fields_read_failed', error); return true }))) {
      droppedByPath.delete(pathKey)
      return
    }
    save = serialize(written.object, written.raw, earlier).save
  }
  try {
    const recorded = await recordDroppedFieldsConflict(root, { kind: details.kind, objectId: details.objectId, relativePath: details.path, writtenContent: save.text, keptContent: save.keptText })
    if (recorded === null) throw new Error('this device cannot write the inbox')
    droppedByPath.set(pathKey, save.dropped)
  } catch (error) {
    logRuntimeError('vault.dropped_fields_record_failed', error)
    const why = error instanceof Error && error.message ? error.message : 'unknown error'
    throw new VaultSaveConflictError(
      { ...details, unrecordedEdit: save.droppedLines.join('\n') },
      `${details.path} was saved without the fields Poutine doesn't use, and they could NOT be put in the sync conflict inbox (${why}). Copy them from this notice before dismissing it.`,
    )
  }
}

type ConflictContents = { diskContent: string; localContent: string; baseContent: string | undefined }

/** Refuses a save that would overwrite `diskContent`: the in-app version goes to the sync
 *  conflict inbox, and the error says whether it is safe there (STORE-4). */
async function refuseConflictingSave(root: string, details: { kind: ObjectKind; objectId: string; path: string }, contents: ConflictContents, why: string): Promise<never> {
  const { kind, objectId, path: relativePath } = details
  let inboxFailure = ''
  try {
    const recorded = await recordLocalSaveConflict(root, { kind, objectId, relativePath, ...contents })
    if (recorded === null) inboxFailure = 'this device cannot write the inbox'
  } catch (error) {
    inboxFailure = error instanceof Error && error.message ? error.message : 'unknown error'
  }
  if (inboxFailure) {
    // Never claim the edit is safe in the inbox when it is not (STORE-4): the
    // in-app copy (the open panel) is now the only place the edit lives.
    throw new VaultSaveConflictError(
      { ...details, unrecordedEdit: contents.localContent },
      `${relativePath} ${why}. The file was not overwritten, and the in-app version could NOT be saved to the sync conflict inbox (${inboxFailure}). Copy your edit from this notice before dismissing it.`,
    )
  }
  pathsWithRecordedConflicts.add(objectBaseKey(joinVaultPath(root, relativePath)))
  notifyVaultSaveConflict({ root, kind, objectId, relativePath })
  throw new VaultSaveConflictError(details, `${relativePath} ${why}. The file was not overwritten; the in-app version is in the sync conflict inbox.`)
}

/** The user chose "Save Draft Over Latest Base" for this object: its next save
 *  resolves conflicting fields with the in-app values (non-conflicting disk
 *  changes are still merged in) and clears its conflict-inbox entry. */
export function preferInAppVersionOnNextSave(root: string, kind: ObjectKind, id: string) {
  preferInAppPaths.add(objectBaseKey(joinVaultPath(root, vaultPathForObject(kind, id))))
}

/** "Discard Changes": re-read the object's file and adopt it as the
 *  base, so the in-app copy (and later edits) build on what is on disk now. */
export async function reloadObjectFromDisk(root: string, kind: ObjectKind, id: string): Promise<WorkspaceObject | null> {
  const path = joinVaultPath(root, vaultPathForObject(kind, id))
  const current = await readExistingVaultText(path)
  if (current === null) {
    forgetObjectBase(path)
    return null
  }
  const object = parseRevision(kind, current)
  if (object) recordObjectBase(path, current)
  const pathKey = objectBaseKey(path)
  preferInAppPaths.delete(pathKey)
  // Discarding the in-app edit resolves its conflict-inbox entry in favour of the disk.
  // Stryker disable next-line ConditionalExpression: equivalent — clearing an inbox that has no entry for the path writes nothing
  if (pathsWithRecordedConflicts.delete(pathKey)) await clearLocalSaveConflict(root, vaultPathForObject(kind, id)).catch((error) => logRuntimeError('vault.conflict_clear_failed', error))
  return object
}
