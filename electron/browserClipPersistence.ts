import { contentRevision } from '../src/domain/contentRevision'
import { vaultPathForObject } from '../src/domain/objectSchemas'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from '../src/domain/objectYaml'
import { assertReferenceFieldsHoldIds } from '../src/domain/referenceIntegrity'
import { mergeReclippedNote, mergeReclippedSource, replacedClipAssets, type BrowserClipImportPlan, type ReplacedClipAsset } from '../src/domain/browserClipImport'
import { createShortId } from '../src/domain/ids'
import type { NoteRecord, SourceRecord } from '../src/domain/types'
import type { FileLinker } from '../src/services/readModel/fileLinks'
import { pathCompareKey } from '../src/domain/textFold'
import type { VaultBatchResult, VaultFileOp } from './vaultWriteQueue'
import { errorMessage } from '../src/domain/errors.ts'

export type BrowserClipPersistenceDeps = {
  /** The vault file's text now (vault-relative path), or null when it does not exist; throws when it can't be read (READ-2). */
  readText(relativePath: string): Promise<string | null>
  /** The vault file's bytes now, or null when it does not exist; throws when it can't be read. */
  readBytes(relativePath: string): Promise<Uint8Array | null>
  /** Whether a vault file exists (skips re-writing a content-addressed screenshot). */
  exists(relativePath: string): boolean | Promise<boolean>
  /** The hash the clip named its files by (`planBrowserClipImport`'s `hash`). */
  hash(content: string | Uint8Array): string | Promise<string>
  /** The read model's `fileLinkers`: the objects whose markdown links any of these vault-relative paths (compared case-insensitively); throws when the index can't answer (rebuilding, not ready). */
  fileLinkers(paths: readonly string[]): Promise<readonly FileLinker[]>
    /** The vault's write queue (electron/vaultWriteQueue.ts): the clip is one of its batch jobs. */
  queue: { batch(ops: readonly VaultFileOp[]): Promise<VaultBatchResult> }
}

/** A replaced capture file the clip did not delete, and why. */
export type KeptClipFile = { path: string; reason: 'edited' | 'linked' | 'unknown' }

/** A file changed between the read and the job this many times in a row: the clip gives up. */
const maxSourceRaces = 3

/**
 * Writes a clip as ONE batch job of the vault's write queue (STORE-9): every file of it is
 * written atomically (a temp file renamed over the target, `writeVaultFileDurably`), the
 * preconditions of all its files are checked before any is written, and the queue's next
 * commit takes the whole clip, never a part of it.
 *
 * The source id is derived from the page's canonical URL, so clipping a page again finds its
 * source: the clipped copy is refreshed and every other field — the user's edits, createdAt,
 * unknown fields — is kept (`mergeReclippedSource`, STORE-4). The companion note's id is
 * derived from the source id (F7), so a re-clip finds that note too and only appends to it
 * (`mergeReclippedNote`); a note at that id of another source is left alone and the clip gets
 * a fresh one. Every merge is decided from the file (READ-3) and the write carries that file's
 * revision, so a file changed in between is re-read and merged again, never overwritten; a
 * file that exists but can't be read or parsed stops the clip before anything is written
 * (READ-2). Tasks get fresh ids and are only ever created; reference fields must hold ids
 * (KIND-3, `assertReferenceFieldsHoldIds`, the save boundary's check).
 *
 * A re-clip's replaced capture files (readable text and HTML, screenshot, thumbnail) are
 * deleted in the same batch, after its writes, so a failed write leaves them in place
 * (`clipAssetDeletes`). Content-addressed assets are checked together before that write. A
 * check that throws fails the clip and writes nothing.
 */
export async function persistBrowserClipImportPlan(plan: BrowserClipImportPlan, deps: BrowserClipPersistenceDeps) {
  const sourcePath = vaultPathForObject('source', plan.source.id)
  const notePath = vaultPathForObject('note', plan.note.id)
  assertReferenceFieldsHoldIds('note', plan.note)
  if (plan.task) assertReferenceFieldsHoldIds('task', plan.task)

  const assetPresent = await Promise.all(plan.assets.map(async (asset) => (
    asset.skipIfExists ? await deps.exists(asset.relativePath) : false
  )))
  const assetOps: VaultFileOp[] = []
  for (let index = 0; index < plan.assets.length; index += 1) {
    if (assetPresent[index]) continue
    const asset = plan.assets[index]
    if (!asset) continue
    assetOps.push(typeof asset.content === 'string'
      ? { type: 'write', path: asset.relativePath, content: asset.content }
      : { type: 'writeBinary', path: asset.relativePath, bytes: asset.content })
  }
  const taskOps: VaultFileOp[] = plan.task ? [{
    type: 'write',
    path: vaultPathForObject('task', plan.task.id),
    content: serializeWorkspaceObject('task', plan.task, { preserveUnknownFrom: null }),
    createOnly: true,
  }] : []

  for (let attempt = 1; ; attempt += 1) {
    const existingSource = await readExisting<SourceRecord>(deps, sourcePath, 'source', `The page's existing source ${sourcePath}`)
    const source = existingSource ? mergeReclippedSource(existingSource.record, plan.source) : plan.source
    const sourceOp: VaultFileOp = {
      type: 'write',
      path: sourcePath,
      content: serializeWorkspaceObject('source', source, { preserveUnknownFrom: existingSource?.text ?? null }),
      ...(existingSource ? { expectedRevision: contentRevision(existingSource.text) } : { createOnly: true }),
    }
    const existingNote = await readExisting<NoteRecord>(deps, notePath, 'note', `The page's companion note ${notePath}`)
    const { noteId, noteOp, reclipped } = companionNoteOp(plan, notePath, existingNote)
    const deletes = existingSource ? await clipAssetDeletes(replacedClipAssets(existingSource.record, source), assetOps, deps) : { ops: [], kept: [] }
    const retried = [sourceOp, ...(noteOp ? [noteOp] : []), ...deletes.ops]
    const ops = [...assetOps, sourceOp, ...taskOps, ...(noteOp ? [noteOp] : []), ...deletes.ops]
    const result = await deps.queue.batch(ops)
    if (result.ok) return { sourceId: plan.source.id, noteId, taskId: plan.task?.id, keptFiles: deletes.kept, ...(reclipped ? { reclipped: true as const } : {}) }
    const failed = ops[result.failedOp]
    if (failed && retried.includes(failed) && attempt < maxSourceRaces) continue
    if (failed && retried.includes(failed)) throw new Error(`The page's ${failed === sourceOp ? `source ${sourcePath}` : `file ${'path' in failed ? failed.path : ''}`} kept changing while it was clipped; nothing was clipped.`)
    const path = failed && 'path' in failed ? failed.path : 'a clip file'
    throw new Error(`Cannot create ${path}: it already exists; nothing was clipped.`)
  }
}

/** A clip from outside the window (the extension) that found the page's note already there tells the vault's windows; the in-app browser's window gets the result from browser:clip. */
export function tellVaultWindowsOfReclip(saved: { noteId?: string; reclipped?: true }, origin: 'extension' | 'in-app-browser' | undefined, send: (event: { noteId: string }) => void) {
  if (saved.reclipped && saved.noteId && origin !== 'in-app-browser') send({ noteId: saved.noteId })
}

async function readExisting<T>(deps: BrowserClipPersistenceDeps, path: string, kind: 'source' | 'note', label: string): Promise<{ text: string; record: T } | null> {
  try {
    const text = await deps.readText(path)
    return text === null ? null : { text, record: parseWorkspaceObjectForKind(text, kind) as T }
  } catch (error) {
    throw new Error(`${label} could not be read (${errorMessage(error)}); nothing was clipped.`, { cause: error })
  }
}

/**
 * The companion note's write: created, appended to (`mergeReclippedNote`), or none.
 * `reclipped` is true when the page's own note already existed (the window says "Already clipped").
 */
function companionNoteOp(plan: BrowserClipImportPlan, notePath: string, existing: { text: string; record: NoteRecord } | null): { noteId: string; noteOp: VaultFileOp | null; reclipped?: true } {
  if (!existing) return { noteId: plan.note.id, noteOp: { type: 'write', path: notePath, content: serializeWorkspaceObject('note', plan.note, { preserveUnknownFrom: null }), createOnly: true } }
  if (existing.record.sourceId !== plan.source.id) {
    const note = { ...plan.note, id: createShortId('note') }
    return { noteId: note.id, noteOp: { type: 'write', path: vaultPathForObject('note', note.id), content: serializeWorkspaceObject('note', note, { preserveUnknownFrom: null }), createOnly: true } }
  }
  const merged = mergeReclippedNote(existing.record, plan.note)
  if (!merged) return { noteId: plan.note.id, noteOp: null, reclipped: true }
  return {
    noteId: plan.note.id,
    noteOp: { type: 'write', path: notePath, content: serializeWorkspaceObject('note', merged, { preserveUnknownFrom: existing.text }), expectedRevision: contentRevision(existing.text) },
    reclipped: true,
  }
}

/**
 * The deletes of a re-clip's replaced capture files, through the write queue (STORE-9; the
 * vault's git history keeps the committed file, the queue's delete has no undo of its own).
 * A file is deleted only while it is what the earlier clip of this source wrote: its content
 * still hashes to the hash its name carries (else the user edited it), and no object's markdown
 * links its path (the read model's file_links, compared case-insensitively; else it is linked elsewhere). When that can't be told (the index can't
 * answer), the file stays (READ-2). Each delete carries the revision it was decided on, so a
 * file changed before the job is re-checked, never deleted unseen (READ-3).
 */
async function clipAssetDeletes(replaced: readonly ReplacedClipAsset[], writes: readonly VaultFileOp[], deps: BrowserClipPersistenceDeps): Promise<{ ops: VaultFileOp[]; kept: KeptClipFile[] }> {
  const written = new Set(writes.map((op) => ('path' in op ? op.path : '')))
  const candidates = replaced.filter((asset) => !written.has(asset.path))
  const kept: KeptClipFile[] = []
  const unedited: ReplacedClipAsset[] = []
  for (const asset of candidates) {
    const content = asset.binary ? await deps.readBytes(asset.path) : await deps.readText(asset.path)
    if (content === null) continue
    if (!String(await deps.hash(content)).startsWith(asset.hashPart)) kept.push({ path: asset.path, reason: 'edited' })
    else unedited.push(asset)
  }
  if (unedited.length === 0) return { ops: [], kept }
  let linked: Set<string>
  try {
    linked = new Set((await deps.fileLinkers(unedited.map((asset) => asset.path))).map((link) => link.toPath))
  } catch {
    return { ops: [], kept: [...kept, ...unedited.map((asset) => ({ path: asset.path, reason: 'unknown' as const }))] }
  }
  const ops: VaultFileOp[] = []
  for (const asset of unedited) {
    if (linked.has(pathCompareKey(asset.path))) {
      kept.push({ path: asset.path, reason: 'linked' })
      continue
    }
    const text = await deps.readText(asset.path)
    if (text !== null) ops.push({ type: 'delete', path: asset.path, expectedRevision: contentRevision(text) })
  }
  return { ops, kept }
}
