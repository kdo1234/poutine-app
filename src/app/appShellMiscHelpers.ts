import type { Dispatch, SetStateAction } from 'react'
import { deleteBlockedNotice, linkCopiedNotice } from '../domain/appNotices'
import { objectReferenceUrl } from '../domain/objectReferenceLinks'
import { publishAppNotice } from './appNoticeStore'
import { uniqueSortedNames } from '../domain/references'
import { taskEditorDraftFromField } from './appHelpers'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { type VaultSettings } from '../services/vaultSettings'
import { vaultPathForObject } from '../domain/objectSchemas'
import { rawNoFileText } from './rawPanelSource'
import { reloadOfficialTaskExtractorWith, saveSystemPromptSettingWith } from './settingsActions'
import { loadFullVaultForReindex } from '../services/vault'
import { loadVaultSettings } from '../services/vaultSettings'
import { loadOfficialTaskExtractorConfig, type OfficialTaskExtractorConfig } from '../services/taskExtractorConfig'
import { deviceIndexPlatform } from '../services/deviceIndexService'
import type { VaultBootApi } from './useVaultBoot'
import type {
  ChatCreationContext,
} from '../domain/ruleAdapters'
import type {
  ObjectKind, TaskRecord,
  SelectedObjectIds,
} from '../domain/types'
import type { TaskEditorDraft } from './types'

/* ────────────────────────────────────────────────────────────────────────── */
/* toggleAppMode                                                              */
/* ────────────────────────────────────────────────────────────────────────── */

interface ToggleAppModeDeps {
  appMode: 'basic' | 'advanced'
  setAppMode: (mode: 'basic' | 'advanced') => void
}

export function makeToggleAppMode(deps: ToggleAppModeDeps) {
  return function toggleAppMode() {
    deps.setAppMode(deps.appMode === 'advanced' ? 'basic' : 'advanced')
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/* Settings save/reload wrappers                                              */
/* ────────────────────────────────────────────────────────────────────────── */

type SettingsActionsDeps = {
  workspaceReady: boolean
  vaultPath: string
  vaultSettings: VaultSettings
  systemPromptDraft: string
  currentUserDraftInvalid: boolean
  currentUserDraftId: string
  officialTaskExtractorTomlDraft: string
  officialTaskExtractorConfig: OfficialTaskExtractorConfig
  setVaultSettings: (settings: VaultSettings) => void
  setCurrentUserDraft: Dispatch<SetStateAction<string>>
  setOfficialTaskExtractorConfig: Dispatch<SetStateAction<OfficialTaskExtractorConfig>>
  setOfficialTaskExtractorTomlDraft: Dispatch<SetStateAction<string>>
}

export function makeSettingsActions(deps: SettingsActionsDeps) {
  async function saveSystemPromptSetting() {
    return saveSystemPromptSettingWith({
      workspaceReady: deps.workspaceReady, vaultPath: deps.vaultPath, vaultSettings: deps.vaultSettings,
      systemPromptDraft: deps.systemPromptDraft,
      currentUserDraftInvalid: deps.currentUserDraftInvalid, currentUserDraftId: deps.currentUserDraftId,
      officialTaskExtractorTomlDraft: deps.officialTaskExtractorTomlDraft, officialTaskExtractorConfig: deps.officialTaskExtractorConfig,
      setVaultSettings: deps.setVaultSettings, setCurrentUserDraft: deps.setCurrentUserDraft,
      setOfficialTaskExtractorConfig: deps.setOfficialTaskExtractorConfig,
      setOfficialTaskExtractorTomlDraft: deps.setOfficialTaskExtractorTomlDraft,
    })
  }
  async function reloadOfficialTaskExtractorSetting() {
    await reloadOfficialTaskExtractorWith({
      workspaceReady: deps.workspaceReady, vaultPath: deps.vaultPath,
      setOfficialTaskExtractorConfig: deps.setOfficialTaskExtractorConfig,
      setOfficialTaskExtractorTomlDraft: deps.setOfficialTaskExtractorTomlDraft,
    })
  }
  return { saveSystemPromptSetting, reloadOfficialTaskExtractorSetting }
}

/* ────────────────────────────────────────────────────────────────────────── */
/* reloadVaultFromDisk                                                        */
/* ────────────────────────────────────────────────────────────────────────── */

interface ReloadVaultDeps {
  vaultPath: string
  vaultOpsRef: { current: {
    applyLoadedVault: VaultBootApi['applyLoadedVault']
  } | null }
  flushUnsavedData?: (reason: string) => Promise<void> | void
  setWorkspaceReady: (next: boolean) => void
}

export function makeReloadVaultFromDisk(deps: ReloadVaultDeps) {
  return async function reloadVaultFromDisk() {
    const { vaultPath, vaultOpsRef, flushUnsavedData, setWorkspaceReady } = deps
    if (vaultPath === noVaultSelectedLabel) return
    await flushUnsavedData?.('reload-vault-from-disk')
    const settings = await loadVaultSettings(vaultPath)
    const [result, extractorConfig] = await Promise.all([
      loadFullVaultForReindex(vaultPath, settings.currentUserId || undefined),
      loadOfficialTaskExtractorConfig(vaultPath),
    ])
    vaultOpsRef.current?.applyLoadedVault(result, settings, extractorConfig)
    // The device index owner reads every file again too (READ-6).
    await deviceIndexPlatform()?.rebuildVaultInIndexService?.(vaultPath).catch((error: unknown) => { logRuntimeError('index.rebuild_failed', error); return null })
    setWorkspaceReady(true)
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/* Selected object id setters                                                 */
/* ────────────────────────────────────────────────────────────────────────── */

export function makeSelectedObjectIdActions(
  setSelectedObjectIds: Dispatch<SetStateAction<SelectedObjectIds>>,
) {
  function setSelectedObjectId(kind: ObjectKind, id: string) {
    setSelectedObjectIds((current) => ({ ...current, [kind]: id }))
  }
  function clearSelectedObjectId(kind: ObjectKind) {
    setSelectedObjectIds((current) => {
      const next = { ...current }
      delete next[kind]
      return next
    })
  }
  return { setSelectedObjectId, clearSelectedObjectId }
}

/* ────────────────────────────────────────────────────────────────────────── */
/* Chat context + task draft helpers                                          */
/* ────────────────────────────────────────────────────────────────────────── */

interface ChatCreationContextDeps {
  chatContextProjectId: string
  chatContextTaskId: string
  chatContextTranscriptId: string
}

export function makeChatCreationContext(deps: ChatCreationContextDeps) {
  return function chatCreationContext(): ChatCreationContext {
    return {
      projectId: deps.chatContextProjectId || undefined,
      taskId: deps.chatContextTaskId || undefined,
      transcriptId: deps.chatContextTranscriptId || undefined,
    }
  }
}

interface TaskDraftDeps {
  draftField: (id: string, field: string, fallback?: unknown) => unknown
  patchDrafts: (id: string, patch: Record<string, unknown>) => void
}

export function makeTaskDraftActions(deps: TaskDraftDeps) {
  function taskEditorDraft(task: TaskRecord): TaskEditorDraft {
    return taskEditorDraftFromField(task, deps.draftField)
  }
  function updateTaskDraft(task: TaskRecord, patch: Partial<TaskEditorDraft>) {
    deps.patchDrafts(task.id, patch)
  }
  function setTaskAssigneeDraft(task: TaskRecord, names: string[]) {
    updateTaskDraft(task, { assignees: uniqueSortedNames(names) })
  }
  return { taskEditorDraft, updateTaskDraft, setTaskAssigneeDraft }
}

/* ────────────────────────────────────────────────────────────────────────── */
/* Vault path for raw object                                                  */
/* ────────────────────────────────────────────────────────────────────────── */

export function makeRawPathForObject(vaultPath: string) {
  return function rawPathForObject(kind: ObjectKind, id: string) {
    return vaultPath !== noVaultSelectedLabel && id ? joinVaultPath(vaultPath, vaultPathForObject(kind, id)) : ''
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/* openRawObjectText                                                          */
/* ────────────────────────────────────────────────────────────────────────── */

/** Opens an object's Raw view: the panel reads the file's bytes from disk itself (SD5). */
export function makeOpenRawObjectText(openRawTextPanel: (title: string, body: string, sourceId: string, filePath: string) => void) {
  return function openRawObjectText(title: string, sourceId: string, filePath: string) {
    openRawTextPanel(title, rawNoFileText, sourceId, filePath)
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/* openVaultSearchForText                                                     */
/* ────────────────────────────────────────────────────────────────────────── */

interface OpenVaultSearchDeps {
  setGlobalSearchDraft: (next: string) => void
  setGlobalSearchQuery: (next: string) => void
  setActiveWorkspaceSection: (next: 'search') => void
  openWorkspaceSection: (section: 'search') => void
}

export function makeOpenVaultSearchForText(deps: OpenVaultSearchDeps) {
  return function openVaultSearchForText(text: string) {
    const query = text.trim()
    if (!query) return
    deps.setGlobalSearchDraft(query)
    deps.setGlobalSearchQuery(query)
    deps.setActiveWorkspaceSection('search')
    deps.openWorkspaceSection('search')
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/* clearObjectEditorState                                                     */
/* ────────────────────────────────────────────────────────────────────────── */

import { moveRecordKey, withoutRecordKeys } from './appHelpers'
import type { ObjectTouchedFields } from './types'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { logRuntimeError } from '../services/logger'

interface ClearObjectEditorStateDeps {
  setObjectSaveErrors: Dispatch<SetStateAction<Record<string, string>>>
  setObjectSaveAttempts: Dispatch<SetStateAction<Record<string, boolean>>>
  setObjectTouchedFields: Dispatch<SetStateAction<ObjectTouchedFields>>
}

export function makeClearObjectEditorState(deps: ClearObjectEditorStateDeps) {
  return function clearObjectEditorState(oldKey: string, newKey: string) {
    deps.setObjectSaveErrors((current) => withoutRecordKeys(current, [oldKey, newKey]))
    deps.setObjectSaveAttempts((current) => moveRecordKey(current, oldKey, newKey))
    deps.setObjectTouchedFields((current) => moveRecordKey(current, oldKey, newKey))
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/* Misc                                                                       */
/* ────────────────────────────────────────────────────────────────────────── */

export async function copyText(text: string) {
  await navigator.clipboard?.writeText(text)
}

/** Copies one object's poutine link, naming its vault, and tells the user. Menus call this, not the clipboard. */
export async function copyObjectLink(id: string, vaultId: string) {
  const trimmed = id.trim()
  if (!trimmed || typeof navigator.clipboard?.writeText !== 'function') return
  await copyText(objectReferenceUrl(trimmed, vaultId.trim()))
  publishAppNotice(linkCopiedNotice())
}

/** A refused delete, through the notify owner (W15: never a window.alert). */
export function showDeleteBlocked(reason: string) {
  publishAppNotice(deleteBlockedNotice(reason))
}

export function isObjectContextMenuTarget(
  item: { kind?: string; id?: string },
  objectContextMenu: { kind?: string; id?: string; targets?: { kind?: string; id?: string }[] } | null,
) {
  if (!item.kind || !objectContextMenu) return false
  const targets = objectContextMenu.targets?.length ? objectContextMenu.targets : [objectContextMenu]
  return targets.some((target) => target.kind === item.kind && target.id === item.id)
}
