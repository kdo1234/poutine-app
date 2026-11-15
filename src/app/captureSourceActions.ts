import { mergeReclippedNote, mergeReclippedSource } from '../domain/browserClipImport'
import { captureSource, companionNoteForSource, mergeCapturedFileSource, type CapturedImage, type CaptureFileOrigin, type CaptureSourceLinks, type CaptureWebOrigin } from '../domain/captureSource'
import { nowDate, nowIso } from '../domain/dateKeys'
import { errorMessage } from '../domain/errors'
import { createShortId } from '../domain/ids'
import { vaultPathForObject } from '../domain/objectSchemas'
import { parseWorkspaceObjectForKind } from '../domain/objectYaml'
import { sourceAssetRoot } from '../domain/sources'
import type { CapturedPage } from '../domain/ocrTypes'
import type { NoteRecord, ObjectKind, SourceRecord, WorkspaceObject } from '../domain/types'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { platformApi } from '../platform/platformApi'
import { logRuntimeError } from '../services/logger'
import { windowSourcePageStore } from '../services/sourcePageWindowPort'
import type { VaultWriteAttribution } from '../services/vaultWritePrecondition'
import { readVaultTextIfPresent } from '../services/vaultFileRead'
import { vaultWriteCoordinatorFor } from '../services/vaultWriteCoordinatorRegistry'
import { saveObjectMutationRequest, type ObjectMutationSource, type SaveManyRequest } from './objectMutationCoordinator'

/** A companion note as a capture-save item. */
function noteSaveItem(note: NoteRecord, previous?: NoteRecord): CapturedWrite {
  return { kind: 'note', object: note, ...(previous ? { previous } : {}) }
}

/** One object in a capture save. `previous` is the file as it was read (STORE-4). */
export type CapturedWrite = {
  kind: ObjectKind
  object: WorkspaceObject
  previous?: WorkspaceObject
}

export type CaptureSaveDeps = {
  vaultPath: string
  save: (items: readonly CapturedWrite[]) => Promise<void>
}

export type CapturedFileInput = {
  name: string
  bytes?: Uint8Array
  byteSize?: number
  /** A picker copy already inside the vault. It is moved, not copied across the bridge. */
  stagedFrom?: string
}

export type CaptureSaveOutcome = {
  saved: Array<{ source: SourceRecord; updated: boolean; note?: NoteRecord }>
  refusals: string[]
}

type ReadRecord =
  | { status: 'absent' }
  | { status: 'present'; record: WorkspaceObject }
  | { status: 'unreadable'; message: string }

/** The save-many request for one capture. All of it lands, or none of it stays (Z6). */
export function capturedSaveRequest(source: ObjectMutationSource, items: readonly CapturedWrite[]): SaveManyRequest {
  return {
    source,
    allOrNothing: true,
    mutations: items.map((item) => saveObjectMutationRequest({
      kind: item.kind,
      object: item.object,
      ...(item.previous ? { previous: item.previous } : {}),
    })),
  }
}

/**
 * Saves each file as a source through `captureSource`. An existing source of the same bytes
 * is updated in the capture fields only. A file that cannot be read is left as it is (READ-2).
 */
export async function saveCapturedFiles(
  deps: CaptureSaveDeps & { origin: CaptureFileOrigin; note?: string; links?: CaptureSourceLinks; now?: string },
  files: readonly CapturedFileInput[],
): Promise<CaptureSaveOutcome> {
  const saved: CaptureSaveOutcome['saved'] = []
  const refusals: string[] = []
  for (const file of files) {
    const one = await saveOneFile(deps, file)
    if (one.refusal) refusals.push(one.refusal)
    if (one.saved) saved.push(one.saved)
  }
  return { saved, refusals }
}

/**
 * A camera capture of N pages as ONE image source (D2), linked like Quick Entry's other captures;
 * the optional text becomes its companion note. Pages are stored by the page store (no recognizer
 * passed: the store uses the platform's).
 */
export async function saveCapturedPages(
  deps: CaptureSaveDeps & { note?: string; links?: CaptureSourceLinks },
  pages: readonly CapturedPage[],
): Promise<CaptureSaveOutcome> {
  try {
    const source = await windowSourcePageStore(deps.vaultPath).createImageSource({ pages, ...(deps.links ? { links: deps.links } : {}) })
    const text = deps.note?.trim() ?? ''
    const note = text ? companionNoteForSource({ sourceId: source.id, text, ...(deps.links?.projectId ? { projectId: deps.links.projectId } : {}), now: nowIso() }) : undefined
    const refusals: string[] = []
    if (note) {
      try {
        await deps.save([noteSaveItem(note)])
      } catch (error) {
        refusals.push(errorMessage(error))
      }
    }
    return { saved: [{ source, updated: false, ...(note && refusals.length === 0 ? { note } : {}) }], refusals }
  } catch (error) {
    return { saved: [], refusals: [`The captured pages weren't saved: ${errorMessage(error)}`] }
  }
}

/** A URL dropped on Sources: the same planner as a web clip, saved from this window. */
export async function saveCapturedWebClip(deps: CaptureSaveDeps, input: { url: string; origin: CaptureWebOrigin }): Promise<CaptureSaveOutcome> {
  let captured: Awaited<ReturnType<typeof captureSource>>
  try {
    captured = await captureSource({
      origin: input.origin,
      clip: { url: input.url, title: input.url, now: nowDate().toISOString() },
    })
  } catch (error) {
    return { saved: [], refusals: [errorMessage(error)] }
  }
  if (!captured.ok || captured.shape !== 'web') {
    return { saved: [], refusals: [captured.ok ? 'That link was not saved as a source.' : captured.message] }
  }
  const plan = captured.plan
  const existingSource = await readRecord(deps.vaultPath, 'source', plan.source.id)
  if (existingSource.status === 'unreadable') return { saved: [], refusals: [existingSource.message] }
  const source = existingSource.status === 'present'
    ? mergeReclippedSource(existingSource.record as SourceRecord, plan.source)
    : plan.source
  const notePlan = await noteWrite(deps.vaultPath, plan.note, source.id)
  if (notePlan.refusal) return { saved: [], refusals: [notePlan.refusal] }
  const coordinator = vaultWriteCoordinatorFor(deps.vaultPath)
  const written: string[] = []
  const keep = protectedAssetPaths(existingSource.status === 'present' ? existingSource.record as SourceRecord : null)
  try {
    for (const asset of plan.assets) {
      const absolute = joinVaultPath(deps.vaultPath, asset.relativePath)
      await coordinator.writeVaultFile(deps.vaultPath, absolute, asset.content)
      written.push(asset.relativePath)
    }
    const items: CapturedWrite[] = [{ kind: 'source', object: source, ...(existingSource.status === 'present' ? { previous: existingSource.record } : {}) }]
    if (notePlan.note) items.push(noteSaveItem(notePlan.note, notePlan.previous))
    if (plan.task) items.push({ kind: 'task', object: plan.task })
    await deps.save(items)
    if (existingSource.status === 'present') {
      const kept = protectedAssetPaths(source)
      await deleteAssetFiles(deps.vaultPath, [...keep].filter((path) => !kept.has(path)).map((path) => joinVaultPath(deps.vaultPath, path)))
    }
    return { saved: [{ source, updated: existingSource.status === 'present', ...(notePlan.note ? { note: notePlan.note } : {}) }], refusals: [] }
  } catch (error) {
    await deleteAssetFiles(deps.vaultPath, written.filter((path) => !keep.has(path)).map((path) => joinVaultPath(deps.vaultPath, path)))
    return { saved: [], refusals: [errorMessage(error)] }
  }
}

async function saveOneFile(
  deps: CaptureSaveDeps & { origin: CaptureFileOrigin; note?: string; links?: CaptureSourceLinks; now?: string },
  file: CapturedFileInput,
): Promise<{ saved?: CaptureSaveOutcome['saved'][number]; refusal?: string }> {
  const byteSize = file.bytes ? file.bytes.byteLength : file.byteSize
  if (byteSize == null) {
    await deleteStaged(deps.vaultPath, file.stagedFrom)
    return { refusal: `“${file.name || 'The file'}” couldn't be read.` }
  }
  const captured = await captureSource({
    origin: deps.origin,
    name: file.name,
    byteSize,
    ...(file.bytes ? { bytes: file.bytes } : {}),
    ...(deps.note ? { note: deps.note } : {}),
    ...(deps.links ? { links: deps.links } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  })
  if (captured.ok && captured.shape === 'image') return saveImageFile(deps, captured, file)
  if (!captured.ok || captured.shape !== 'file') {
    await deleteStaged(deps.vaultPath, file.stagedFrom)
    return { refusal: captured.ok ? `“${file.name}” isn't a source Poutine can keep.` : captured.message }
  }
  if (!captured.bytes && !file.stagedFrom) {
    return { refusal: `“${file.name || 'The file'}” couldn't be read.` }
  }
  const existing = await readRecord(deps.vaultPath, 'source', captured.source.id)
  if (existing.status === 'unreadable') return { refusal: existing.message }
  const source = existing.status === 'present'
    ? mergeCapturedFileSource(existing.record as SourceRecord, captured.source)
    : captured.source
  const notePlan = captured.note ? await noteWrite(deps.vaultPath, captured.note, source.id) : {}
  if ('refusal' in notePlan) return { refusal: notePlan.refusal }
  const coordinator = vaultWriteCoordinatorFor(deps.vaultPath)
  const absolute = joinVaultPath(deps.vaultPath, captured.assetRelativePath)
  const previousAsset = existing.status === 'present' ? (existing.record as SourceRecord).assetPath : ''
  let placed: 'write' | 'move' | null = null
  try {
    if (captured.bytes) {
      await coordinator.writeVaultFile(deps.vaultPath, absolute, captured.bytes)
      placed = 'write'
    } else if (file.stagedFrom) {
      await coordinator.moveVaultFile(deps.vaultPath, file.stagedFrom, absolute)
      placed = 'move'
    }
    const items: CapturedWrite[] = [{ kind: 'source', object: source, ...(existing.status === 'present' ? { previous: existing.record } : {}) }]
    if (notePlan.note) items.push(noteSaveItem(notePlan.note, notePlan.previous))
    await deps.save(items)
    if (previousAsset && previousAsset !== captured.assetRelativePath && previousAsset.startsWith(`${sourceAssetRoot(source.id)}/`)) {
      await coordinator.deleteVaultFile(deps.vaultPath, joinVaultPath(deps.vaultPath, previousAsset)).catch((error) => logRuntimeError('source.replaced_asset', error))
    }
    return { saved: { source, updated: existing.status === 'present', ...(notePlan.note ? { note: notePlan.note } : {}) } }
  } catch (error) {
    if (placed === 'write' && previousAsset !== captured.assetRelativePath) {
      await coordinator.deleteVaultFile(deps.vaultPath, absolute).catch((rollbackError) => logRuntimeError('source.rollback_failed', rollbackError))
    }
    if (placed === 'move' && file.stagedFrom) {
      await coordinator.moveVaultFile(deps.vaultPath, absolute, file.stagedFrom).catch((rollbackError) => logRuntimeError('source.rollback_failed', rollbackError))
    }
    return { refusal: errorMessage(error) }
  }
}

/**
 * An image file becomes a one-page image source (D2, D3): its bytes normalized to a JPEG page (D4)
 * and saved by the page store, read with Vision in that save when this device has it (D6). The same
 * image again (its content id is on disk) keeps the source and its pages as they are.
 */
async function saveImageFile(
  deps: CaptureSaveDeps & { note?: string },
  captured: CapturedImage,
  file: CapturedFileInput,
): Promise<{ saved?: CaptureSaveOutcome['saved'][number]; refusal?: string }> {
  const planned = captured.source
  const existing = await readRecord(deps.vaultPath, 'source', planned.id)
  if (existing.status === 'unreadable') {
    await deleteStaged(deps.vaultPath, file.stagedFrom)
    return { refusal: existing.message }
  }
  const notePlan = captured.note ? await noteWrite(deps.vaultPath, captured.note, planned.id) : {}
  if ('refusal' in notePlan) {
    await deleteStaged(deps.vaultPath, file.stagedFrom)
    return { refusal: notePlan.refusal }
  }
  let source: SourceRecord
  try {
    if (existing.status === 'present') {
      source = existing.record as SourceRecord
    } else {
      source = await storeCapturedImage(deps.vaultPath, planned, captured.bytes ?? await readStagedBytes(file.stagedFrom))
    }
  } catch (error) {
    return { refusal: `“${file.name || 'The image'}” wasn't saved: ${errorMessage(error)}` }
  } finally {
    await deleteStaged(deps.vaultPath, file.stagedFrom)
  }
  if (notePlan.note) {
    try {
      await deps.save([noteSaveItem(notePlan.note, notePlan.previous)])
    } catch (error) {
      return { saved: { source, updated: existing.status === 'present' }, refusal: errorMessage(error) }
    }
  }
  return { saved: { source, updated: existing.status === 'present', ...(notePlan.note ? { note: notePlan.note } : {}) } }
}

/**
 * A captured image (captureSource's planned source and the file's bytes) saved as a one-page image
 * source: normalized to a D4 page by this platform and created by the page store, which reads it
 * with this device's Vision (D6). `attribution` tags the writes as an agent run's (FR87).
 */
export async function storeCapturedImage(vaultPath: string, planned: SourceRecord, bytes: Uint8Array, attribution: VaultWriteAttribution = {}): Promise<SourceRecord> {
  const api = platformApi()
  if (!api?.normalizePageImage) throw new Error('Images cannot be saved as pages in this app build.')
  const page = await api.normalizePageImage(bytes, planned.mimeType)
  return windowSourcePageStore(vaultPath, attribution).createImageSource({
    pages: [page],
    id: planned.id,
    contentHash: planned.contentHash,
    name: planned.name,
    originalFileName: planned.originalFileName,
    links: { projectId: planned.projectId, taskId: planned.taskId, chatId: planned.chatId, people: planned.people },
  })
}

async function readStagedBytes(stagedFrom: string | undefined): Promise<Uint8Array> {
  const api = platformApi()
  if (!stagedFrom || !api?.readBinaryFile) throw new Error('The image could not be read.')
  return new Uint8Array(await api.readBinaryFile(stagedFrom))
}

async function noteWrite(vaultPath: string, planned: NoteRecord, sourceId: string): Promise<{ note?: NoteRecord; previous?: NoteRecord; refusal?: string }> {
  const existing = await readRecord(vaultPath, 'note', planned.id)
  if (existing.status === 'unreadable') return { refusal: existing.message }
  if (existing.status === 'absent') return { note: planned }
  const record = existing.record as NoteRecord
  if (record.sourceId && record.sourceId !== sourceId) {
    return { note: { ...planned, id: createShortId('note') } }
  }
  const merged = mergeReclippedNote(record, planned)
  if (!merged) return {}
  return { note: merged, previous: record }
}

async function readRecord(vaultPath: string, kind: 'source' | 'note', id: string): Promise<ReadRecord> {
  try {
    const text = await readVaultTextIfPresent(joinVaultPath(vaultPath, vaultPathForObject(kind, id)))
    if (text === null) return { status: 'absent' }
    return { status: 'present', record: parseWorkspaceObjectForKind(text, kind) }
  } catch (error) {
    return { status: 'unreadable', message: errorMessage(error) }
  }
}

function protectedAssetPaths(existing: SourceRecord | null): Set<string> {
  if (!existing) return new Set()
  return new Set([existing.assetPath, existing.readableHtmlPath, existing.readableMarkdownPath, existing.screenshotPath, existing.screenshotThumbPath].filter(Boolean))
}

async function deleteAssetFiles(vaultPath: string, paths: readonly string[]) {
  const coordinator = vaultWriteCoordinatorFor(vaultPath)
  for (const path of paths) {
    await coordinator.deleteVaultFile(vaultPath, path).catch((error) => logRuntimeError('source.rollback_failed', error))
  }
}

async function deleteStaged(vaultPath: string, stagedFrom: string | undefined) {
  if (!stagedFrom) return
  await vaultWriteCoordinatorFor(vaultPath).deleteVaultFile(vaultPath, stagedFrom).catch((error) => logRuntimeError('source.staged_cleanup_failed', error))
}
