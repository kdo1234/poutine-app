import type { EditorStates } from '../objectStateHelperDeps'
import type { CreateOptions } from '../kindHooks/kindCreators'
import type { SourceRecord } from '../../domain/types'
import { openDraftRecord } from '../openedDrafts'
import type { WorkspaceOpenMode } from '../types'
import type { ReadModelReader } from '../../services/readModel/client/types'
import { type EditorStatesFor } from '../objectStateHelperDeps'
import { createBlankSourceRecord } from '../../domain/sourceCreation'
import { intakeSizeRejection, readIntakeBytes } from '../../domain/fileIntake'
import { sourceCapturedNotice, sourceRefusedNotice } from '../../domain/appNotices'
import { getDeviceClass, isMobileDeviceClass } from '../deviceClass'
import { requestSourceAddSheet } from '../cameraSourceRequest'
import { platformApi } from '../../platform/platformApi'
import type { PickedAttachmentFile } from '../../platform/vaultPlatformTypes'
import { publishAppNotice } from '../appNoticeStore'
import type { CaptureSourceLinks } from '../../domain/captureSource'
import { capturedSaveRequest, saveCapturedFiles, saveCapturedWebClip, type CapturedFileInput } from '../captureSourceActions'
import { throwIfMutationFailed } from '../objectMutationCoordinator'
import type { OrchestratorDraftMutations } from './kindSave'

export interface SourceOrchestratorContext extends OrchestratorDraftMutations {
  workspaceReady: boolean
  /** Loaded sources: only the saved source's own previous version is looked up here. */
  sourceRecords: SourceRecord[]
  /** The primary vault's reader: a save resolves the project draft's id over the whole vault through it
   *  (a saved source keeps a project that is not loaded), never a render answer. */
  readModel: ReadModelReader
  /** The vault this save writes, so a delete during the await is not written back (APP-4). */
  sessionVaultId?: string
  vaultPath: string
  /** Editor states over a view (objectStateHelpers): a save checks validity over answers fetched through `readModel`. */
  editorStatesFor: (...args: Parameters<EditorStatesFor>) => { editorStates: Pick<EditorStates, 'source'> }
  openSourcePanel: (id: string, mode?: WorkspaceOpenMode) => void
}

type SourceCaptureOptions = { open?: boolean; mode?: WorkspaceOpenMode; note?: string; projectId?: string; url?: string }

export function makeSourceOrchestrators(ctx: SourceOrchestratorContext) {
  /** A host that can pick a file and then read or move it. Null opens a blank source instead. */
  function attachmentFilePicker() {
    const api = platformApi()
    const pickSourceFile = api?.pickSourceFile?.bind(api)
    if (!api || !pickSourceFile || (!api.readBinaryFile && !api.moveFile)) return null
    return { api, pickSourceFile }
  }

  function sourceCreateFromButton(options: CreateOptions<'source'> = {}) {
    if (!ctx.workspaceReady) return
    if (!attachmentFilePicker()) {
      openBlank(options.mode, options.display?.trim() ?? '')
      return
    }
    const importFile = () => { void sourceImportFile({ open: true, mode: options.mode, origin: 'new-source' }) }
    // Touch devices have no context menu: the "+" opens the Import / Take Photo / Scan Document sheet.
    if (isMobileDeviceClass(getDeviceClass()) && requestSourceAddSheet(importFile)) return
    importFile()
  }

  /** Import file, and New Source on a host that has a file picker. Cancel writes nothing. */
  async function sourceImportFile(options: SourceCaptureOptions & { origin?: 'import' | 'new-source' } = {}) {
    if (!ctx.workspaceReady) return
    const host = attachmentFilePicker()
    if (!host) {
      openBlank(options.mode)
      return
    }
    const { api, pickSourceFile } = host
    let picked: PickedAttachmentFile | null
    try {
      picked = await pickSourceFile()
    } catch {
      openBlank(options.mode)
      return
    }
    if (!picked) return
    if (picked.stagedInVault) {
      await capturePrepared([{ name: picked.fileName, byteSize: picked.byteSize, stagedFrom: picked.path }], { ...options, origin: options.origin ?? 'import' })
      return
    }
    const tooLarge = picked.byteSize == null ? null : intakeSizeRejection(picked.fileName, picked.byteSize, 'source')
    if (tooLarge) {
      publishAppNotice(sourceRefusedNotice(tooLarge.message))
      return
    }
    let bytes: Uint8Array
    try {
      if (!api.readBinaryFile) throw new Error('Binary file reads are unavailable on this platform.')
      bytes = await api.readBinaryFile(picked.path)
    } catch (error) {
      publishAppNotice(sourceRefusedNotice(error instanceof Error && error.message ? error.message : 'Unable to read the chosen file.'))
      return
    }
    await capturePrepared([{ name: picked.fileName, bytes, byteSize: bytes.byteLength }], { ...options, origin: options.origin ?? 'import' })
  }

  /**
   * A file dropped or pasted on an object (a note's editor): a source linked to that object, with a
   * fresh id. Returns the source for the caller's body link, or null with the refusal in the error tray.
   */
  async function sourceCreateFromFile(file: File, links: CaptureSourceLinks): Promise<{ id: string; title: string } | null> {
    if (!ctx.workspaceReady) return null
    const read = await readIntakeBytes(file, 'source')
    if (!read.ok) {
      publishAppNotice(sourceRefusedNotice(read.message))
      return null
    }
    const outcome = await capturePrepared([{ name: file.name, bytes: read.bytes, byteSize: read.byteSize }], { origin: 'object-drop', links }, false)
    for (const message of outcome.refusals) publishAppNotice(sourceRefusedNotice(message))
    const saved = outcome.saved[0]?.source
    return saved ? { id: saved.id, title: saved.name || file.name } : null
  }

  /** A drop on the Sources list or the sidebar Sources row. A URL drop is a web source. */
  async function sourceCaptureFromFiles(files: readonly File[], options: SourceCaptureOptions = {}) {
    if (!ctx.workspaceReady) return
    if (files.length === 0 && options.url) {
      const outcome = await saveCapturedWebClip({
        vaultPath: ctx.vaultPath,
        save: (items) => saveItems('drag-drop', items),
      }, { url: options.url, origin: 'sources-drop' })
      publishOutcome(outcome, options)
      return
    }
    const prepared: CapturedFileInput[] = []
    const early: string[] = []
    for (const file of files) {
      const read = await readIntakeBytes(file, 'source')
      if (!read.ok) {
        early.push(read.message)
        continue
      }
      prepared.push({ name: file.name, bytes: read.bytes, byteSize: read.byteSize })
    }
    const outcome = await capturePrepared(prepared, { ...options, origin: 'sources-drop' }, false)
    publishOutcome({ saved: outcome.saved, refusals: [...early, ...outcome.refusals] }, options)
  }

  async function capturePrepared(files: readonly CapturedFileInput[], options: SourceCaptureOptions & { origin: 'import' | 'new-source' | 'sources-drop' | 'object-drop'; links?: CaptureSourceLinks }, announce = true) {
    const outcome = await saveCapturedFiles({
      vaultPath: ctx.vaultPath,
      origin: options.origin,
      ...(options.note ? { note: options.note } : {}),
      ...(options.links ? { links: options.links } : options.projectId ? { links: { projectId: options.projectId } } : {}),
      save: (items) => saveItems(options.origin === 'sources-drop' || options.origin === 'object-drop' ? 'drag-drop' : 'orchestrator', items),
    }, files)
    if (announce) publishOutcome(outcome, options)
    return outcome
  }

  function publishOutcome(outcome: { saved: Array<{ source: SourceRecord; updated: boolean }>; refusals: string[] }, options: SourceCaptureOptions) {
    for (const item of outcome.saved) publishAppNotice(sourceCapturedNotice(item.source, item.updated))
    for (const message of outcome.refusals) publishAppNotice(sourceRefusedNotice(message))
    const first = outcome.saved[0]
    if (options.open && first) ctx.openSourcePanel(first.source.id, options.mode)
  }

  async function saveItems(source: 'drag-drop' | 'orchestrator', items: Parameters<typeof capturedSaveRequest>[1]) {
    const report = await ctx.saveManyObjectMutations(capturedSaveRequest(source, items))
    throwIfMutationFailed(report, 'Unable to save the source.')
  }

  function openBlank(mode?: WorkspaceOpenMode, typedName = '') {
    const source = createBlankSourceRecord()
    openDraftRecord(source, typedName ? { name: typedName } : {}, ctx.patchDrafts, () => ctx.openSourcePanel(source.id, mode))
  }

  return { sourceCreateFromButton, sourceImportFile, sourceCaptureFromFiles, sourceCreateFromFile }
}
