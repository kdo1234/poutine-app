import { useInsertionEffect, useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { readRawSetting } from '../domain/settings/readSetting'
import { writeAppSettingsPatch, queueAppSettingsPatch } from '../services/appSettingsPatch'
import { trackVaultActivity } from '../services/vaultActivity'
import { isWorkspaceObjectContentPath, type VaultLoadResult } from '../services/vault'
import { isRawObjectPanel } from './rawPanelSource'
import { applyScopedVaultReindex } from '../services/scopedVaultReindex'
import { defaultVaultSettings, vaultSettingsPath, type VaultSettings } from '../services/vaultSettings'
import { applySharedVaultChatPolicy } from './sharedVaultChats'
import { giveVaultNewIdentity, loadEffectiveVaultSettings } from '../services/vaultIdentityService'
import { isVaultConfigFileError, vaultConfigReloadRequestedEvent } from './vaultConfigFileErrors'
import { defaultOfficialTaskExtractorConfig, loadOfficialTaskExtractorConfig, officialTaskExtractorConfigPath, serializeOfficialTaskExtractorConfig, type OfficialTaskExtractorConfig } from '../services/taskExtractorConfig'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { vaultForgetPatch, vaultRecordForPath, type VaultRecord } from '../platform/vaultIdentity'
import { platformMethod } from '../platform/platformApi'
import { currentPlatformUiPolicy, platformRuntimePolicy } from './platformPolicy'
import { emptySession } from '../data/sample'
import { createDeferredVaultRefreshScheduler } from './deferredVaultRefresh'
import { clearDeletedHereForVault, mergeLoadedWorkspaceObjects, type LocalObjectMergeHints } from '../services/localObjectMergeHints'
import { recordRuntimeBreadcrumb, recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import { logRuntimeError, poutineRuntimeLogger } from '../services/logger'
import { syncReportedVaultChanges } from './syncReportedVaultChanges'
import { emitGitHistoryInvalidated } from './gitHistoryInvalidation'
import { syncEventTargetsVault } from './syncEventVaultFilter'
import { classifyVaultChange, dispatchChatChanges, vaultChangesForVault } from './vaultChangeClassification'
import { isRuntimeInternalVaultPath } from '../domain/runtimeInternalPaths'
import { sameVaultRoot } from '../domain/vaultEventRouting'
import { vaultOpenElsewhereMessage, vaultUnavailableCopy, vaultUnavailableReason, type VaultUnavailableReason } from '../domain/vaultWatch'
import { isObjectWorkspacePanel } from '../platform/objectPanelIdentity'
import type { SessionDocument, VaultChangeEvent, WorkspaceObject, SelectedObjectIds } from '../domain/types'
import type { ReindexStatus, WorkspacePanel } from './types'
import { emitInvariantProbe } from '../platform/invariantProbe'
import type { ReadModelReader } from '../services/readModel/client/types'
import { awaitDeviceIndexWrites, deviceIndexPlatform, deviceIndexTransport, deviceIndexVaultReady, holdReadsUntilVaultReady } from '../services/deviceIndexService'
import { CopiedVaultError } from '../domain/vaultPathIdentity'
import { pendingPrimaryCopy, registryForPrimaryCopy, resolvePrimaryVaultIdentity } from './primaryVaultIdentity'
import type { PendingCopiedVault } from './useMountedVaultsController'
import { indexedStatusLabel } from './uiText'
import { createNoteCheckboxReconciler } from './noteCheckboxProjection'
import { systemPromptDraftAfterLoad } from './currentUserDraft'
import { vaultSwitchRefusal, VaultSwitchRefusedError, type FlushUnsavedDataOptions, type UnsavedDataFlush } from './vaultSwitchGuard'
import { setChatDeviceFromBoot } from './chatDeviceBoot'
import { configureLanSync, lanDeviceIdentityStore } from './lanSyncAdapter'
import { clearVaultWatchReady, markVaultWatchReady } from './vaultWatchReady'
import { logUiPromiseFailure, reportUiPromiseFailure, showRestoreRecoveredNotice, showVaultReadErrors } from './appNoticeStore'
import { errorMessageOr } from '../domain/errors.ts'
import { appErrorDetailEntry, appErrorEntry, type AppErrorEntry, type ShowAppError } from '../services/vaultFileErrorMessage'
import { nowDate, nowMs } from '../domain/dateKeys'

type VaultLoadError = { path: string; message: string }

/**
 * Identity of one vault mounted into this window's session (Phase 8 step 3,
 * docs/multi-vault-session-design.md, MountedVaultRuntime). The boot pipeline
 * is parameterized by this ref so it can run once per mounted vault; the
 * single-vault app calls it exactly once with the session's primary vault.
 */
export type MountedVaultRef = { vaultId: string; path: string }

export interface VaultBootContext {
  reindexStatusPhase: string

  /** Publishes one load error as its own notice (X6). */
  showAppError: ShowAppError
  /** The problem at a path is gone: its notices resolve. */
  resolveAppErrors: (path: string) => void
  /** The config files' load problems as last read (FR60); Settings reads them. */
  setVaultConfigFileErrors: (errors: readonly AppErrorEntry[]) => void
  setVaultSettings: (settings: VaultSettings) => void
  setSystemPromptDraft: Dispatch<SetStateAction<string>>
  /** The live draft, read when a boot starts so typing during that boot is not replaced by the load. */
  systemPromptDraftRef?: MutableRefObject<string>
  /** The system prompt as last saved or loaded (the app's vault settings): tells an unsaved draft edit apart on a reload. */
  savedSystemPrompt?: string
  setCurrentUserDraft: (value: string) => void
  setOfficialTaskExtractorConfig: (config: OfficialTaskExtractorConfig) => void
  setOfficialTaskExtractorTomlDraft: (value: string) => void
  setSettingsSavedMessage: (value: string) => void
  setWorkspaceObjects: Dispatch<SetStateAction<WorkspaceObject[]>>
  setPersistedObjectIds: Dispatch<SetStateAction<Set<string>>>
  /** Whether the persisted ids are known: false when the read model could not list them. */
  setPersistedObjectIdsKnown?: (known: boolean) => void
  setSession: Dispatch<SetStateAction<SessionDocument>>
  setMarkdownDraft: (value: string) => void
  setReindexStatus: (status: ReindexStatus) => void
  setWorkspaceReady: (ready: boolean) => void
  setVaultId: (id: string) => void
  setVaultRegistry: Dispatch<SetStateAction<Record<string, VaultRecord>>>
  setWorkspacePanels?: Dispatch<SetStateAction<WorkspacePanel[]>>
  setRightWorkspaceTabGroups?: Dispatch<SetStateAction<string[][]>>
  setActiveWorkspaceTabId?: Dispatch<SetStateAction<string>>
  setActiveRightWorkspaceTabIds?: Dispatch<SetStateAction<string[]>>
  setFocusedWorkspacePanelId?: (id: string) => void
  setExpandedWorkspacePanelId?: Dispatch<SetStateAction<string>>
  setSelectedObjectIds?: Dispatch<SetStateAction<SelectedObjectIds>>
  setObjectFieldDrafts?: Dispatch<SetStateAction<Record<string, Record<string, unknown>>>>
  objectFieldDraftsRef?: MutableRefObject<Record<string, Record<string, unknown>>>
  onIncomingWorkspaceObjects?: (objects: readonly WorkspaceObject[]) => void
  clearWorkspacePanelAutosaveTimers?: (ids: Iterable<string>) => void
  resetListPanelState?: () => void
  localObjectMergeHintsRef: MutableRefObject<LocalObjectMergeHints>

  /** A vault switch passes `refuseUnsavable` and refuses on the report (vaultSwitchGuard.ts). */
  flushUnsavedData: (reason: string, options?: FlushUnsavedDataOptions) => Promise<UnsavedDataFlush | void> | void
  /**
   * The window's read model over the device index (READ-6): the boot reads the vault's
   * persisted object ids through it (any scope).
   */
  readModel?: ReadModelReader
  /**
   * The primary vault is a copy of another known folder's vault (null: it is not, or no longer):
   * the copied-vault confirmation offers `givePrimaryOwnIdentity` (MountedVaultsController).
   */
  onPrimaryCopy?: (copy: PendingCopiedVault | null) => void
}

const deviceIndexErrorPath = '.poutine/device-index'
const instanceOwnerPath = '.poutine/instance-owner.json'

/** The helper serves this vault's inbox once the watch has mounted it. No device id yet: the later boot configure does it. */
async function configureInboxHelper(vaultPath: string, disposed: () => boolean) {
  const settings = await lanDeviceIdentityStore().readAppSettings?.().catch((error: unknown) => { logRuntimeError('settings.inbox_helper_read_failed', error); return undefined })
  if (disposed()) return
  const raw = settings ? readRawSetting(settings, 'bluetoothDeviceIdentity') : undefined
  if (!raw || typeof raw !== 'object') return
  const deviceId = (raw as { deviceId?: unknown }).deviceId
  if (typeof deviceId !== 'string' || !deviceId.trim()) return
  const deviceName = (raw as { deviceName?: unknown }).deviceName
  configureLanSync({
    deviceId: deviceId.trim(),
    deviceName: typeof deviceName === 'string' ? deviceName.trim() : '',
    repoPath: vaultPath,
  })
}

/**
 * The ids a write batch of the device index just made persisted: a file that reached the vault
 * while the window was closed or running is indexed after the boot listed the persisted ids,
 * and until it is in them its panel opens as a blank new record (STORE-2, READ-6). Only the
 * batch's own ids (a kind-wide or whole-vault batch: every id), so a local delete's id is not
 * brought back by an older batch. Throws when the read model cannot answer.
 */
async function idsPersistedByIndexBatch(readModel: ReadModelReader | undefined, vaultId: string, changed: ReadonlyArray<{ id?: string }>): Promise<string[]> {
  if (!readModel || changed.length === 0) return []
  const indexed = await readModel.withScope(vaultId).query('persistedObjectIds', {})
  if (!indexed) return []
  const named = changed.every((item) => item.id)
  const batchIds = new Set(changed.map((item) => item.id))
  return named ? indexed.filter((id) => batchIds.has(id)) : indexed
}

/**
 * The boot of a vault (the device index owner is the window's index, READ-6): waits until the
 * owner has the vault built and caught up, reads its persisted object ids through the read
 * model, and loads its config. No index is loaded, built or caught up in the window. A folder
 * that is a copy of another folder's vault (`knownCopy`, or the owner refuses it) is not read:
 * its `copy` goes to the copied-vault flow (which gives it its own identity).
 */
async function deviceIndexBootData(vaultPath: string, readModel: ReadModelReader | undefined, knownCopy: CopiedVaultError | null = null) {
  const ready = knownCopy ? null : await deviceIndexVaultReady(vaultPath)
  const errors: VaultLoadError[] = []
  let persistedIds: string[] | null = null
  let changed = 0
  let copy = knownCopy
  if (ready && !ready.ok) {
    if (ready.code === 'vault-root-conflict') copy = new CopiedVaultError(vaultPath, ready.existingRoot, ready.vaultId, false)
    else errors.push({ path: deviceIndexErrorPath, message: ready.message })
  } else if (ready) {
    // The files the device index could not read are the vault's read errors (the window reads no
    // vault file itself): one notice each, resolved once a later read of the file succeeds (SE4).
    showVaultReadErrors(vaultPath, null, ready.readErrors ?? [])
    // How many objects the batch behind the vault's current index version changed (the sidebar's "N changes indexed").
    const indexed = await deviceIndexPlatform()?.indexServiceIndexed(vaultPath).catch((error: unknown) => { logRuntimeError('index.changed_count_failed', error); return null })
    changed = indexed?.changed ?? 0
    persistedIds = readModel ? await readModel.withScope(ready.vaultId).query('persistedObjectIds', {}).catch((error: unknown) => { logRuntimeError('index.persisted_ids_failed', error); return null }) : null
    if (persistedIds === null) errors.push({ path: deviceIndexErrorPath, message: 'The device index could not list the vault\'s objects.' })
  }
  if (copy) errors.push({ path: deviceIndexErrorPath, message: copy.message })
  const config = await loadStrictVaultConfig(vaultPath)
  return { ready, copy, persistedIds, changed, config: { ...config, errors: [...config.errors, ...errors] } }
}

async function loadStrictVaultConfig(root: string): Promise<{
  settings: VaultSettings
  extractorConfig: OfficialTaskExtractorConfig
  errors: VaultLoadError[]
}> {
  const errors: VaultLoadError[] = []
  const [settings, extractorConfig] = await Promise.all([
    loadEffectiveVaultSettings(root).catch((error: unknown) => {
      errors.push({
        path: vaultSettingsPath(root),
        message: errorMessageOr(error, 'Unable to load vault settings.'),
      })
      return defaultVaultSettings
    }),
    loadOfficialTaskExtractorConfig(root).catch((error: unknown) => {
      errors.push({
        path: officialTaskExtractorConfigPath(root),
        message: errorMessageOr(error, 'Unable to load official task extractor config.'),
      })
      return defaultOfficialTaskExtractorConfig
    }),
  ])
  // A shared vault keeps chats off git on this device, also when the flag was synced in (reloadConfigFiles runs this too).
  await applySharedVaultChatPolicy(root, settings).catch((error: unknown) => {
    errors.push({ path: vaultSettingsPath(root), message: `Chats in this shared vault couldn't be kept on this device: ${errorMessageOr(error, 'unknown error')}` })
  })
  return { settings, extractorConfig, errors }
}

function vaultChangeSummary(changes: VaultChangeEvent[]) {
  return changes.slice(0, 20).map((change) => ({
    event: change.event,
    relativePath: change.relativePath ?? '',
    source: change.source,
  }))
}

function panelReferencesRestoredObject(panel: WorkspacePanel) {
  if (isObjectWorkspacePanel(panel)) return true
  if (panel.type === 'object-history' && panel.kind !== 'file') return true
  return isRawObjectPanel(panel)
}

// Panels that only show whatever vault is current (they hold no record ids).
// Everything else addresses records of the vault it was opened in and must not
// survive a switch: an unknown id renders as a blank "new" editor whose autosave
// would write vault A's id into vault B.
const vaultAgnosticPanelTypes = new Set<WorkspacePanel['type']>(['welcome', 'list', 'date', 'utility', 'browser'])

function panelIsVaultScoped(panel: WorkspacePanel) {
  return !vaultAgnosticPanelTypes.has(panel.type)
}

function firstRemainingPanelId(panels: WorkspacePanel[]) {
  return panels.find((panel) => panel.type === 'list')?.id
    ?? panels[0]?.id
    ?? ''
}

export interface VaultBootApi {
  applyLoadedVault: (
    result: VaultLoadResult,
    settings: VaultSettings,
    extractorConfig: OfficialTaskExtractorConfig,
    options?: {
      preserveCurrentSession?: boolean
      replaceObjects?: boolean
      closeObjectPanels?: boolean
      preserveObjects?: boolean
      /** The read model's listing; null when it failed (the ids are unknown, not none). */
      persistedObjectIds?: Iterable<string> | null
    },
  ) => void
  /**
   * Switches the window's primary to the vault at `next`. `knownVaultId`: the durable id the
   * vault is already known and indexed under (a mounted vault brought forward): the window
   * switches straight to it, never through the folder's path-derived id, whose reads the owner
   * answers `unavailable` (READ-5); a genuinely new id is still held until the owner is ready.
   */
  openVaultPath: (next: string, options?: { knownVaultId?: string }) => Promise<void>
  chooseVault: () => Promise<void>
  runManualReindex: () => Promise<void>
  /**
   * The primary vault is a copy (`onPrimaryCopy`): writes a durable id of its own into the
   * copy's settings (the original is not touched) and boots it again under that id — the owner
   * re-keys it and indexes it as its own vault.
   */
  givePrimaryOwnIdentity: () => Promise<void>
  /** The primary's folder could not be opened (SE2, SE3): the window shows the reason's screen instead of the vault. */
  unavailableVaultFolder: UnavailableVaultFolder | null
}

/**
 * The primary vault's folder could not be opened, for a typed reason (SE3): gone (moved,
 * renamed, deleted, or a disk not mounted), no permission, expired access, or a read failure.
 * Nothing re-creates it (SE2).
 */
export type UnavailableVaultFolder = {
  path: string
  reason: VaultUnavailableReason
  /** Open the folder again (it may be back, or the disk mounted). */
  retry: () => void
  /** Remove the vault from the known-vault list; the window then has no vault open. */
  forget: () => Promise<void>
}

export function useMountedVaultBoot(vaultRef: MountedVaultRef, ctx: VaultBootContext): VaultBootApi {
  const vaultPath = vaultRef.path
  const {
    reindexStatusPhase,
    showAppError, resolveAppErrors, setVaultConfigFileErrors, setVaultSettings, setSystemPromptDraft, systemPromptDraftRef, savedSystemPrompt, setCurrentUserDraft,
    setOfficialTaskExtractorConfig, setOfficialTaskExtractorTomlDraft, setSettingsSavedMessage,
    setWorkspaceObjects, setPersistedObjectIds, setPersistedObjectIdsKnown, setSession, setMarkdownDraft,
    setReindexStatus, setWorkspaceReady, setVaultId, setVaultRegistry,
    setWorkspacePanels, setRightWorkspaceTabGroups, setActiveWorkspaceTabId,
    setActiveRightWorkspaceTabIds, setFocusedWorkspacePanelId, setExpandedWorkspacePanelId,
    setSelectedObjectIds, setObjectFieldDrafts, objectFieldDraftsRef,
    onIncomingWorkspaceObjects,
    clearWorkspacePanelAutosaveTimers, resetListPanelState,
    localObjectMergeHintsRef,
    flushUnsavedData,
    readModel,
    onPrimaryCopy,
  } = ctx
  const onPrimaryCopyRef = useRef(onPrimaryCopy)
  useInsertionEffect(() => { onPrimaryCopyRef.current = onPrimaryCopy })
  // The primary is a copy of another folder's vault (until it is given its own identity).
  const primaryCopyRef = useRef<CopiedVaultError | null>(null)
  const readModelRef = useRef(readModel)
  useInsertionEffect(() => { readModelRef.current = readModel })
  // Latest openVaultPath call wins: an earlier switch still awaiting disk must not
  // apply its vault's settings/objects over the vault the user switched to since.
  const openVaultSequenceRef = useRef(0)
  const flushUnsavedDataRef = useRef(flushUnsavedData)
  const onIncomingWorkspaceObjectsRef = useRef(onIncomingWorkspaceObjects)
  // Read by the event routing below without re-running the boot effect when the
  // fallback id is swapped for the stamped one (adoptCanonicalVaultId).
  const vaultIdRef = useRef(vaultRef.vaultId)
  // The path whose folder the last open could not open and why, and a counter Try again bumps to open it again.
  const [unavailableFolder, setUnavailableFolder] = useState<{ path: string; reason: VaultUnavailableReason } | null>(null)
  const [vaultOpenAttempt, setVaultOpenAttempt] = useState(0)
  useEffect(() => {
    vaultIdRef.current = vaultRef.vaultId
  }, [vaultRef.vaultId])

  function preservePersistedIdsForInFlightWrites(nextPersistedIds: Set<string>, currentPersistedIds: Set<string>) {
    for (const [objectId, entry] of localObjectMergeHintsRef.current.writes) {
      if (entry.confirmedAtMs === undefined && currentPersistedIds.has(objectId)) nextPersistedIds.add(objectId)
    }
  }

  useEffect(() => {
    flushUnsavedDataRef.current = flushUnsavedData
  }, [flushUnsavedData])

  useEffect(() => {
    onIncomingWorkspaceObjectsRef.current = onIncomingWorkspaceObjects
  }, [onIncomingWorkspaceObjects])

  // Closes matching panels and discards every object draft and selection.
  // `leavingVaultId` drops deleted-here marks for that vault only (a switch).
  // A restore passes none: those marks must survive the reload (APP-4).
  const closePanelsAndDiscardDrafts = useCallback((shouldClose: (panel: WorkspacePanel) => boolean, leavingVaultId?: string) => {
    let removedIds = new Set<string>()
    let remaining: WorkspacePanel[] = []
    setWorkspacePanels?.((current) => {
      const next = current.filter((panel) => !shouldClose(panel))
      removedIds = new Set(current.filter((panel) => !next.includes(panel)).map((panel) => panel.id))
      remaining = next
      return removedIds.size === 0 ? current : next
    })
    if (removedIds.size > 0) {
      clearWorkspacePanelAutosaveTimers?.(removedIds)
      const fallbackId = firstRemainingPanelId(remaining)
      if (setRightWorkspaceTabGroups) {
        let nextGroups: string[][] = []
        setRightWorkspaceTabGroups((groups) => {
          nextGroups = groups.map((group) => group.filter((id) => !removedIds.has(id))).filter((group) => group.length > 0)
          return nextGroups
        })
        setActiveRightWorkspaceTabIds?.((ids) => nextGroups.map((group, index) => {
          const currentId = ids[index]
          return currentId && group.includes(currentId) ? currentId : group.at(-1) ?? ''
        }))
      }
      setActiveWorkspaceTabId?.((id) => removedIds.has(id) ? fallbackId : id)
      setFocusedWorkspacePanelId?.('')
      setExpandedWorkspacePanelId?.((id) => removedIds.has(id) ? '' : id)
    }
    setSelectedObjectIds?.({})
    setObjectFieldDrafts?.({})
    if (objectFieldDraftsRef) objectFieldDraftsRef.current = {}
    resetListPanelState?.()
    localObjectMergeHintsRef.current.writes.clear()
    localObjectMergeHintsRef.current.deletes.clear()
    localObjectMergeHintsRef.current.removedElsewhere?.clear()
    if (leavingVaultId) clearDeletedHereForVault(localObjectMergeHintsRef.current, leavingVaultId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Read when settings reload (applyLoadedVault is created once), so an unsaved Settings edit survives a sync.
  const savedSystemPromptRef = useRef(savedSystemPrompt)
  useInsertionEffect(() => { savedSystemPromptRef.current = savedSystemPrompt })
  const applyLoadedVault = useCallback((
    result: VaultLoadResult,
    settings: VaultSettings,
    extractorConfig: OfficialTaskExtractorConfig,
    options: {
      preserveCurrentSession?: boolean
      replaceObjects?: boolean
      closeObjectPanels?: boolean
      preserveObjects?: boolean
      persistedObjectIds?: Iterable<string> | null
      /** A reload of the same vault's settings (a sync changed settings.yaml): an unsaved system-prompt edit is kept. */
      keepSettingsDraftEdits?: boolean
      /** The draft when this boot started. An edit made after that, before the load applied, is kept. */
      draftAtBootStart?: string
    } = {},
  ) => {
    if (options.closeObjectPanels) closePanelsAndDiscardDrafts(panelReferencesRestoredObject)
    // Each read gives the config files' problems as they are now; every other load error is its own notice.
    const loadErrors = result.errors.map((error) => ({ error, entry: appErrorDetailEntry(error.path, error.message) }))
    setVaultConfigFileErrors(loadErrors.filter(({ error }) => isVaultConfigFileError(error)).map(({ entry }) => entry))
    for (const { error, entry } of loadErrors) if (!isVaultConfigFileError(error)) showAppError(entry)
    const savedBefore = savedSystemPromptRef.current
    setVaultSettings(settings)
    setSystemPromptDraft((draft) => systemPromptDraftAfterLoad({
      draft,
      savedBefore,
      loaded: settings.systemPrompt,
      keepEdits: options.keepSettingsDraftEdits === true,
      draftAtBootStart: options.draftAtBootStart,
    }))
    setCurrentUserDraft(settings.currentUserId)
    setOfficialTaskExtractorConfig(extractorConfig)
    setOfficialTaskExtractorTomlDraft(serializeOfficialTaskExtractorConfig(extractorConfig))
    setSettingsSavedMessage('')
    // A failed listing (null) is "unknown": the set is emptied as before, but marked unknown so
    // nothing reads the empty set as "no object is saved" (the session keeps tabs on unknown).
    const persistedIdsFromOptions = options.persistedObjectIds ? new Set(options.persistedObjectIds) : options.persistedObjectIds === null ? new Set<string>() : null
    if (options.persistedObjectIds !== undefined) setPersistedObjectIdsKnown?.(options.persistedObjectIds !== null)
    else if (!options.preserveObjects) setPersistedObjectIdsKnown?.(true)
    if (options.preserveObjects) {
      setPersistedObjectIds((currentPersistedIds) => {
        if (!persistedIdsFromOptions) return currentPersistedIds
        const nextPersistedIds = new Set(persistedIdsFromOptions)
        preservePersistedIdsForInFlightWrites(nextPersistedIds, currentPersistedIds)
        for (const objectId of localObjectMergeHintsRef.current.deletes.keys()) nextPersistedIds.delete(objectId)
        return nextPersistedIds
      })
    } else {
      if (result.objects.length > 0) onIncomingWorkspaceObjectsRef.current?.(result.objects)
      setWorkspaceObjects((current) => {
        const next = options.replaceObjects ? result.objects : mergeLoadedWorkspaceObjects(current, result.objects, localObjectMergeHintsRef.current, nowMs())
        setPersistedObjectIds((currentPersistedIds) => {
          const nextPersistedIds = persistedIdsFromOptions ?? new Set(result.objects.map((object) => object.id))
          if (!options.replaceObjects) {
            preservePersistedIdsForInFlightWrites(nextPersistedIds, currentPersistedIds)
            for (const objectId of localObjectMergeHintsRef.current.deletes.keys()) nextPersistedIds.delete(objectId)
          }
          return nextPersistedIds
        })
        return next
      })
    }
    if (!options.preserveCurrentSession) setSession(emptySession)
    setMarkdownDraft('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The window reads under the vault's stamped id. A path-derived id is only
  // the id while the vault file has none. Main registers the stamped record, as
  // the one record of this folder, when the tab layout next saves under it
  // (vaultActivationPatch); nothing else is re-keyed. Idempotent; no-op while unstamped.
  const adoptCanonicalVaultId = useCallback((root: string, settings: VaultSettings) => {
    const fallbackRecord = vaultRecordForPath(root)
    const canonicalVaultId = settings.vaultId || fallbackRecord.id
    if (canonicalVaultId === fallbackRecord.id) return
    // The window switches its reads to the durable id: they wait until the owner has the vault
    // under it (an unstamped vault just stamped, a copy just given its own id: re-keyed there
    // first), so the switch shows no `unavailable` and no empty list.
    if (canonicalVaultId !== vaultIdRef.current) void holdReadsUntilVaultReady(root, canonicalVaultId)
    setVaultId(canonicalVaultId)
    setVaultRegistry((current) => {
      const pathRecord = current[fallbackRecord.id]
      const next = { ...current }
      delete next[fallbackRecord.id]
      next[canonicalVaultId] = {
        ...(pathRecord ?? {}),
        ...fallbackRecord,
        id: canonicalVaultId,
        ...(settings.name ? { name: settings.name } : {}),
      }
      return next
    })
  }, [setVaultId, setVaultRegistry])

  // The primary is a copy (or no longer one): its id is not adopted — the window reads under the
  // folder's path-derived id, refused with the copy's error — and the confirmation is offered.
  const notePrimaryCopy = useCallback((root: string, copy: CopiedVaultError | null) => {
    const fallbackId = vaultRecordForPath(root).id
    const wasCopy = primaryCopyRef.current !== null && sameVaultRoot(primaryCopyRef.current.path, root)
    primaryCopyRef.current = copy
    // Only a change is announced (a refusal re-asks the vault's reads: its `*`).
    if (!copy && !wasCopy) return
    deviceIndexTransport()?.refuseVault(fallbackId, copy)
    if (copy) {
      setVaultRegistry((current) => registryForPrimaryCopy(current, copy))
      setVaultId(fallbackId)
    }
    onPrimaryCopyRef.current?.(copy ? pendingPrimaryCopy(copy) : null)
  }, [setVaultId, setVaultRegistry])

  // A device index problem an earlier boot reported is gone unless this one reports it again.
  const clearDeviceIndexErrorUnlessReported = useCallback((errors: readonly VaultLoadError[]) => {
    if (errors.some((entry) => entry.path === deviceIndexErrorPath)) return
    resolveAppErrors(deviceIndexErrorPath)
  }, [resolveAppErrors])

  const openVaultPath = useCallback(async (next: string, options: { knownVaultId?: string } = {}) => {
    if (!next) return
    const sequence = ++openVaultSequenceRef.current
    const superseded = () => sequence !== openVaultSequenceRef.current
    const flushed = await flushUnsavedData('vault-switch', { refuseUnsavable: next !== vaultPath })
    if (superseded()) return
    if (next !== vaultPath) {
      // An edit the flush could not write is never discarded: the switch is refused (STORE-4).
      const refusal = vaultSwitchRefusal(flushed)
      if (refusal) throw new VaultSwitchRefusedError(refusal)
      // The previous vault's drafts were just flushed to it; its record tabs, drafts,
      // selection and merge hints must not carry over into `next`.
      closePanelsAndDiscardDrafts(panelIsVaultScoped, vaultIdRef.current)
    }
    const nextVaultRecord = vaultRecordForPath(next)
    setReindexStatus({ phase: 'indexing', label: 'Indexing…' })
    setWorkspaceReady(false)
    queueAppSettingsPatch({ vaultPath: next }, platformRuntimePolicy().appSettings)
    // A vault already known under its durable id (a mounted vault brought forward) keeps it;
    // its boot then finds the id it already reads under and holds nothing.
    const switchVaultId = options.knownVaultId || nextVaultRecord.id
    setVaultId(switchVaultId)
    setVaultRegistry((current) => ({
      ...current,
      [switchVaultId]: switchVaultId === nextVaultRecord.id
        ? { ...(current[nextVaultRecord.id] ?? {}), ...nextVaultRecord }
        : { ...nextVaultRecord, ...(current[switchVaultId] ?? {}), id: switchVaultId, path: nextVaultRecord.path },
    }))
    setWorkspaceObjects([])
    // Another vault: the boot effect of the new path opens its folder, stamps or checks its
    // identity and waits for the owner. The same vault again (already open): its boot runs here.
    if (next !== vaultPath) return
    // The device index owner indexes the vault; the window loads no index.
    const { settings: identity, copy: knownCopy } = await resolvePrimaryVaultIdentity(next)
    // A newer switch won: this one's identity must not be adopted over it.
    if (superseded()) return
    if (!knownCopy) adoptCanonicalVaultId(next, identity)
    const { persistedIds, changed, config, copy } = await deviceIndexBootData(next, readModelRef.current, knownCopy)
    if (superseded()) return
    notePrimaryCopy(next, copy)
    clearDeviceIndexErrorUnlessReported(config.errors)
    applyLoadedVault({ root: next, sessions: [], objects: [], errors: config.errors }, config.settings, config.extractorConfig, {
      preserveCurrentSession: false,
      preserveObjects: true,
      persistedObjectIds: persistedIds,
    })
    const lastRunAt = nowDate().toISOString()
    setReindexStatus({ phase: 'idle', label: indexedStatusLabel(lastRunAt), lastRunAt, deltaCount: changed })
    setWorkspaceReady(true)
  }, [adoptCanonicalVaultId, applyLoadedVault, clearDeviceIndexErrorUnlessReported, closePanelsAndDiscardDrafts, flushUnsavedData, notePrimaryCopy, setReindexStatus, setVaultId, setVaultRegistry, setWorkspaceObjects, setWorkspaceReady, vaultPath])

  const givePrimaryOwnIdentity = useCallback(async () => {
    const copy = primaryCopyRef.current
    if (!copy || !sameVaultRoot(copy.path, vaultPath)) return
    await giveVaultNewIdentity(vaultPath)
    notePrimaryCopy(vaultPath, null)
    // Booted again as its own vault: adopting the new id holds its reads until the owner re-keyed it.
    await openVaultPath(vaultPath)
  }, [notePrimaryCopy, openVaultPath, vaultPath])

  // iOS: the process has one primary vault, and another window just chose another one (APP-5).
  // This window follows it the way its own pick would: its unsaved edits are flushed into the
  // old vault (still mounted for it), its panels close, and the old vault is unmounted.
  useEffect(() => platformRuntimePolicy().vaultEvents?.onPrimaryVaultChanged?.((event) => {
    void openVaultPath(event.root)
  }), [openVaultPath])

  const chooseVault = useCallback(async () => {
    const initialPath = vaultPath === noVaultSelectedLabel ? undefined : vaultPath
    const next = await platformRuntimePolicy().vaultPicker?.chooseVault?.(initialPath ? { initialPath } : undefined)
    if (!next) return
    await openVaultPath(next)
  }, [openVaultPath, vaultPath])

  const runManualReindex = useCallback(async () => {
    if (!platformRuntimePolicy().vaultEvents && !platformRuntimePolicy().vaultFileWatcher) return
    if (vaultPath === noVaultSelectedLabel || reindexStatusPhase === 'indexing') return
    await flushUnsavedData('manual-reindex')
    setReindexStatus({ phase: 'indexing', label: 'Indexing…' })
    // The device index owner reads every file of the vault again.
    try {
      const rebuilt = await deviceIndexPlatform()?.rebuildVaultInIndexService?.(vaultPath)
      if (!rebuilt) throw new Error('The search index could not be rebuilt.')
      // Ask the owner again. A stale "this folder is a copy" (two spellings of one Windows path) must not skip that.
      const booted = await deviceIndexBootData(vaultPath, readModelRef.current)
      notePrimaryCopy(vaultPath, booted.copy)
      if (booted.copy) throw booted.copy
      const indexProblem = booted.config.errors.find((entry) => entry.path === deviceIndexErrorPath)
      if (indexProblem) throw new Error(indexProblem.message)
      adoptCanonicalVaultId(vaultPath, booted.config.settings)
      clearDeviceIndexErrorUnlessReported(booted.config.errors)
      applyLoadedVault({ root: vaultPath, sessions: [], objects: [], errors: booted.config.errors }, booted.config.settings, booted.config.extractorConfig, { preserveObjects: true, persistedObjectIds: booted.persistedIds })
      const lastRunAt = nowDate().toISOString()
      setReindexStatus({ phase: 'idle', label: indexedStatusLabel(lastRunAt), lastRunAt, deltaCount: rebuilt.changed })
      setWorkspaceReady(true)
    } catch (error) {
      setReindexStatus({ phase: 'error', label: errorMessageOr(error, 'The search index could not be rebuilt.') })
      showAppError(appErrorEntry(deviceIndexErrorPath, error, 'reindex-failed'), { supersedes: 'reindex' })
    }
  }, [adoptCanonicalVaultId, applyLoadedVault, clearDeviceIndexErrorUnlessReported, flushUnsavedData, notePrimaryCopy, reindexStatusPhase, setReindexStatus, showAppError, setWorkspaceReady, vaultPath])

  // Vault-load + file-watch effect, relocated from App.tsx body (Phase K6).
  useEffect(() => {
    const runtime = platformRuntimePolicy()
    const api = runtime.vaultEvents
    if (!api || vaultPath === noVaultSelectedLabel) return
    let disposed = false
    let pendingVaultChanges: VaultChangeEvent[] = []
    // Mount the vault in main. The watch answer is that mount; the vault-open repair and snapshot
    // continue on the queue. The boot's git catch-up waits until that snapshot is queued.
    // A refused open (main threw) is a failure to read the folder, not an open vault (SE3).
    const watched = Promise.resolve(runtime.vaultFileWatcher?.watchVault?.(vaultPath)).catch(() => ({ ok: false as const, reason: 'io' as const }))

    /**
     * Settings/config are NOT in the SQLite index: reload them into app state only, reading just
     * the config files, with no index read or write. FR60: a fixed settings file clears its error;
     * a newly broken one shows.
     */
    async function reloadConfigFiles() {
      const { settings, extractorConfig, errors } = await loadStrictVaultConfig(vaultPath)
      if (disposed) return
      applyLoadedVault({ root: vaultPath, sessions: [], objects: [], errors }, settings, extractorConfig, { preserveObjects: true, keepSettingsDraftEdits: true })
    }
    // Settings › Vault "Reload" of an unreadable config file reads only the config files.
    const onConfigReloadRequested = (event: Event) => {
      if ((event as CustomEvent<{ vaultPath?: string }>).detail?.vaultPath === vaultPath) void reloadConfigFiles()
    }
    window.addEventListener(vaultConfigReloadRequestedEvent, onConfigReloadRequested)

    async function refreshVault(changes: VaultChangeEvent[] = [], bootDraft?: { draftAtBootStart: string | undefined }) {
      const isMobileDevice = currentPlatformUiPolicy().isMobile
      const shouldRebuildIndex = changes.length > 0
      recordRuntimeBreadcrumb({
        category: 'vault',
        event: 'refresh_start',
        details: {
          changeCount: changes.length,
          changes: vaultChangeSummary(changes),
          isMobileDevice,
        },
      })
      if (shouldRebuildIndex) setReindexStatus({ phase: 'indexing', label: 'Indexing…' })
      const hasOnlyChatChanges = changes.length > 0 && changes.every((change) => Boolean(change.relativePath?.replace(/^\/+/u, '').startsWith('chat/')))
      if (changes.length > 0 && isMobileDevice && !hasOnlyChatChanges) {
        await flushUnsavedDataRef.current('vault-refresh')
        if (disposed) return
      }
      // DELTA-ONLY: a pending change set NEVER triggers a full vault rescan. The device index
      // owner indexes the changed paths itself (it learns them from the queue or the sync);
      // the window only brings its loaded records and config up to date.
      if (shouldRebuildIndex) {
        const objectChanges = changes.filter((change) => change.relativePath && isWorkspaceObjectContentPath(vaultPath, change.relativePath))
        const chatChanges = changes.filter((change) => change.relativePath?.startsWith('chat/'))
        const settingsChanged = changes.some((change) => change.relativePath?.startsWith('settings/'))

        if (objectChanges.length > 0) {
          // Objects → read just those files. A parse/read failure leaves that object stale
          // until the next change or a manual rebuild — never a rescan.
          await applyScopedVaultReindex({
            root: vaultPath,
            setWorkspaceObjects,
            setPersistedObjectIds,
            hints: localObjectMergeHintsRef.current,
            nowMs: () => nowMs(),
            onIncomingWorkspaceObjects: onIncomingWorkspaceObjectsRef.current,
            reportReadErrors: showVaultReadErrors,
          }, objectChanges.map((change) => ({ path: change.relativePath, status: change.event === 'unlink' ? 'D' : 'M' })))
          if (disposed) return
        }
        if (chatChanges.length > 0) dispatchChatChanges(chatChanges)
        if (settingsChanged) {
          await reloadConfigFiles()
          if (disposed) return
        }
        setReindexStatus({ phase: 'idle', label: 'Indexed' })
        setWorkspaceReady(true)
        return
      }

      await bootFromDeviceIndex(bootDraft)
    }

    /** The vault's boot through the device index owner (no index in the window). */
    async function bootFromDeviceIndex(bootDraft?: { draftAtBootStart: string | undefined }) {
      // A caller that already awaited (the identity stamp) passes the draft from before that.
      // Otherwise snapshot before this function's own awaits (STORE-4).
      const draftAtBootStart = bootDraft ? bootDraft.draftAtBootStart : systemPromptDraftRef?.current
      await watched
      if (disposed) return
      const { persistedIds, changed, config, copy } = await deviceIndexBootData(vaultPath, readModelRef.current, primaryCopyRef.current)
      if (disposed) return
      notePrimaryCopy(vaultPath, copy)
      clearDeviceIndexErrorUnlessReported(config.errors)
      applyLoadedVault({ root: vaultPath, sessions: [], objects: [], errors: config.errors }, config.settings, config.extractorConfig, {
        preserveObjects: true,
        persistedObjectIds: persistedIds,
        draftAtBootStart,
      })
      const lastRunAt = nowDate().toISOString()
      setReindexStatus({ phase: 'idle', label: indexedStatusLabel(lastRunAt), lastRunAt, deltaCount: changed })
      setWorkspaceReady(true)
      emitInvariantProbe({ type: 'vault-ready', root: vaultPath })
      recordRuntimeDiagnostic({ category: 'vault', event: 'refresh_done', details: { mode: 'device_index', errorCount: config.errors.length, persistedObjectCount: persistedIds?.length ?? -1 } })
    }

    async function refreshVaultReplacement() {
      const bootDraft = { draftAtBootStart: systemPromptDraftRef?.current }
      poutineRuntimeLogger.debug('vault.refresh_replacement_started')
      // A restore replaced the working tree. Save first, and stop a recording: the reason is
      // not a flush-only one. A failed flush must not boot onto the restored tree.
      try {
        await flushUnsavedDataRef.current?.('vault-replacement')
      } catch (error) {
        poutineRuntimeLogger.debug('vault.refresh_replacement_flush_failed', {
          message: errorMessageOr(error, 'Unable to save before the restored vault loaded.'),
        })
        return
      }
      if (disposed) return
      // Panels over the restored objects close. Deleted-here marks stay: the restore did not
      // write those objects back (APP-4). The owner catches the vault up; records are read again.
      closePanelsAndDiscardDrafts(panelReferencesRestoredObject)
      setWorkspaceObjects([])
      await bootFromDeviceIndex(bootDraft)
    }

    // Before the watch, the identity stamp and every other await: a system prompt typed while
    // those run is not the draft this boot loaded (STORE-4).
    const bootDraft = { draftAtBootStart: systemPromptDraftRef?.current }
    void trackVaultActivity(async () => {
      // Stamp/migrate BEFORE the first settings load: a relaunch restores the
      // vault through this effect (not openVaultPath), and later saves must
      // key the device-local current user by the stamped id, not the fallback.
      // Answered once the folder is mounted (desktop: the repair continues on the queue;
      // iOS: mounted). A copy's id is not adopted.
      // A folder that is gone or cannot be opened is not booted: nothing reads or writes it (SE2, SE3).
      const unavailable = vaultUnavailableReason(await watched)
      if (disposed) return
      setUnavailableFolder(unavailable ? { path: vaultPath, reason: unavailable } : null)
      if (unavailable) {
        setReindexStatus({ phase: 'idle', label: vaultUnavailableCopy[unavailable].title })
        return
      }
      // The watch mounted the vault. The conflict inbox and its helper do not wait for
      // the identity stamp or the device-index catch-up: both can sit behind the vault-open repair.
      markVaultWatchReady(vaultPath)
      await setChatDeviceFromBoot()
      void configureInboxHelper(vaultPath, () => disposed)
      try {
        const { settings, copy } = await resolvePrimaryVaultIdentity(vaultPath, { opened: watched })
        if (disposed) return
        primaryCopyRef.current = copy
        if (!copy) adoptCanonicalVaultId(vaultPath, settings)
      } catch {
        // best-effort: unreadable settings surface through the refresh path below
      }
      if (disposed) return
      await refreshVault([], bootDraft)
    })
    void (async () => {
      try {
        const watch = await watched
        if (!disposed) showRestoreRecoveredNotice(vaultPath, watch)
      } catch (error: unknown) {
        return reportUiPromiseFailure(error)
      }
    })()
    void (async () => {
      const message = vaultOpenElsewhereMessage(await watched)
      if (disposed || !message) return
      // Another live app instance already owns this vault — this window won't file-watch,
      // auto-commit, or LAN-sync it. Surface it so the user closes the other instance.
      showAppError(appErrorDetailEntry(instanceOwnerPath, message), { supersedes: 'open-elsewhere' })
    })()
    const flushPendingVaultRefresh = () => {
      const changes = pendingVaultChanges
      pendingVaultChanges = []
      return refreshVault(changes)
    }
    const vaultRefreshScheduler = createDeferredVaultRefreshScheduler({
      setTimeout: window.setTimeout,
      clearTimeout: window.clearTimeout,
      shouldDefer: () => false,
      flush: flushPendingVaultRefresh,
    })
    const unsubscribeVaultChanged = api.onVaultChanged?.((changedRoot, change) => {
      if (!sameVaultRoot(changedRoot, vaultPath)) return
      // Routed by the vault id a change carries, then by canonical root.
      // App-internal runtime files (the diagnostics log this handler writes to) are dropped
      // before anything is logged: logging them would write them again, forever.
      const changes = vaultChangesForVault(changedRoot, Array.isArray(change) ? change : change ? [change] : [], { vaultId: vaultIdRef.current, path: vaultPath })
        .filter((item) => !isRuntimeInternalVaultPath(item.relativePath))
      const relevantChanges = changes.filter((item) => classifyVaultChange(vaultPath, item) !== 'ignore')
      if (relevantChanges.length === 0) {
        // Nothing left (every change was the app's own runtime file or irrelevant): an
        // empty refresh would reload the whole vault, and its refresh_done diagnostic is a
        // write that such a bridge reports again — a refresh loop.
        if (changes.length > 0) {
          recordRuntimeDiagnostic({
            category: 'vault',
            event: 'refresh_ignored',
            details: { reasonCode: 'irrelevant_file_change', changeCount: changes.length, changes: vaultChangeSummary(changes) },
          })
        }
        return
      }
      pendingVaultChanges = [...pendingVaultChanges, ...relevantChanges]
      vaultRefreshScheduler.schedule()
    })
    // A task status another window or a sync changed is projected into closed notes, and a
    // note whose linked checkboxes were ticked anywhere patches those tasks (TIN1), from the
    // device index owner's report of the batch (before and after).
    // Every window of the vault gets the batch; one of them (the reconciler's lease) reacts (S27).
    const noteCheckboxReconciler = createNoteCheckboxReconciler(vaultPath)
    const unsubscribeTransitions = deviceIndexTransport()?.subscribe((event) => {
      if (event.vaultId !== vaultIdRef.current || !event.transitions?.length || event.source === 'rebuild') return
      void noteCheckboxReconciler.react(event.transitions)
    })
    const unsubscribeIndexed = deviceIndexTransport()?.subscribe((event) => {
      if (event.vaultId !== vaultIdRef.current || !event.changed?.length) return
      void (async () => {
        try {
          const ids = await idsPersistedByIndexBatch(readModelRef.current, event.vaultId, event.changed)
          if (disposed || ids.length === 0) return
          setPersistedObjectIds((current) => ids.every((id) => current.has(id)) ? current : new Set([...current, ...ids]))
        } catch (error: unknown) {
          // The next batch tries again; the boot's list stays as it was.
          logUiPromiseFailure(error)
        }
      })()
    })
    const unsubscribeVaultReplaced = api.onVaultReplaced?.((event) => {
      if (!sameVaultRoot(event.root, vaultPath)) return
      void refreshVaultReplacement()
    })
    const unsubscribeSync = api.onLanSyncEvent?.((event) => {
      // Main broadcasts helper events to every window; another vault's sync must
      // not reindex (or delete ids from) this window's vault.
      if (!syncEventTargetsVault(event, { vaultPath, vaultId: vaultIdRef.current })) return
      // The post-sync reindex on BOTH platforms. A sync applies the peer's commits to the
      // working tree in a separate process (the desktop helper) or the iOS plugin, and a
      // conflict resolution in the helper rewrites the object it resolved; nothing watches
      // the vault (only Poutine writes it, STORE-9), so the sync's own report is what this
      // window reindexes: the scoped reindex of exactly those paths. Only mobile flushes
      // unsaved data first (refreshVault gates that).
      const changes = syncReportedVaultChanges(vaultPath, event)
      if (changes === null) {
        // The sync couldn't say what it changed ("unknown" is never "nothing"): the device index
        // owner reindexes the whole vault (main's forwardSyncReportToIndexService, the iOS
        // owner's catch-up); once it has, the window boots its records from it again.
        emitGitHistoryInvalidated(vaultPath, 'sync')
        void (async () => {
          try {
            await awaitDeviceIndexWrites(vaultPath)
            return await (disposed ? undefined : refreshVault())
          } catch (error: unknown) {
            return reportUiPromiseFailure(error)
          }
        })()
        return
      }
      // EMPTY ⇒ nothing changed locally (no-op push / already-had pull) → skip.
      if (changes.length === 0) return
      // A sync brought commits: open history panels are stale.
      emitGitHistoryInvalidated(vaultPath, 'sync')
      pendingVaultChanges = [...pendingVaultChanges, ...changes]
      vaultRefreshScheduler.schedule()
    })
    return () => {
      disposed = true
      clearVaultWatchReady(vaultPath)
      vaultRefreshScheduler.cancel()
      unsubscribeVaultChanged?.()
      unsubscribeVaultReplaced?.()
      unsubscribeTransitions?.()
      unsubscribeIndexed?.()
      void noteCheckboxReconciler.dispose()
      unsubscribeSync?.()
      window.removeEventListener(vaultConfigReloadRequestedEvent, onConfigReloadRequested)
      void runtime.vaultFileWatcher?.unwatchVault?.(vaultPath)
    }
  }, [adoptCanonicalVaultId, applyLoadedVault, clearDeviceIndexErrorUnlessReported, closePanelsAndDiscardDrafts, localObjectMergeHintsRef, notePrimaryCopy, setPersistedObjectIds, setReindexStatus, resolveAppErrors, showAppError, setWorkspaceObjects, setWorkspaceReady, systemPromptDraftRef, vaultOpenAttempt, vaultPath])

  const retryUnavailableVaultFolder = useCallback(() => setVaultOpenAttempt((attempt) => attempt + 1), [])
  const forgetUnavailableVault = useCallback(async () => {
    const forgottenId = vaultIdRef.current
    // The device-local vault-id.yaml goes too (VaultIdentity.forget on desktop's helper and on iOS). A failure is
    // logged: the list entry still goes, and a later handshake reads the kept id as before.
    await platformMethod('lanSyncForgetRepo')?.(vaultPath).catch((error: unknown) => logRuntimeError('vault.forget_identity_failed', error))
    const api = platformRuntimePolicy().appSettings
    const patch = api?.readAppSettings ? vaultForgetPatch(await api.readAppSettings(), forgottenId) : null
    if (patch) await writeAppSettingsPatch(patch, api)
    setVaultRegistry((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== forgottenId)))
    setVaultId('')
  }, [setVaultId, setVaultRegistry, vaultPath])
  const unavailableVaultFolder = unavailableFolder !== null && unavailableFolder.path === vaultPath
    ? { path: vaultPath, reason: unavailableFolder.reason, retry: retryUnavailableVaultFolder, forget: forgetUnavailableVault }
    : null

  return { applyLoadedVault, openVaultPath, chooseVault, runManualReindex, givePrimaryOwnIdentity, unavailableVaultFolder }
}
