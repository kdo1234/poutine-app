import type { Dispatch, SetStateAction } from 'react'
import type { VaultSettings } from '../services/vaultSettings'
import { patchVaultSettings } from '../services/vaultSettingsWrite'
import { saveCurrentUserForVault } from '../services/vaultIdentityService'
import { vaultSettingsKeyFor } from '../services/vaultSettings'
import { userFacingError } from '../domain/errorText/errorCore'
import { clearVaultSettingsSectionError, setVaultSettingsSectionStatus, vaultSettingsSectionSavedMessage, type VaultSettingsSection } from './vaultSettingsSaveStatus'
import { loadOfficialTaskExtractorConfig, officialTaskExtractorConfigProblem, parseOfficialTaskExtractorConfig, saveOfficialTaskExtractorConfig, serializeOfficialTaskExtractorConfig, type OfficialTaskExtractorConfig } from '../services/taskExtractorConfig'

export interface SaveSystemPromptSettingContext {
  workspaceReady: boolean
  vaultPath: string
  vaultSettings: VaultSettings
  systemPromptDraft: string
  currentUserDraftInvalid: boolean
  currentUserDraftId: string
  officialTaskExtractorTomlDraft: string
  /** The extractor as last loaded or saved: the draft is saved only when it differs, and only over this file. */
  officialTaskExtractorConfig: OfficialTaskExtractorConfig
  setVaultSettings: (next: VaultSettings) => void
  setCurrentUserDraft: Dispatch<SetStateAction<string>>
  setOfficialTaskExtractorConfig: Dispatch<SetStateAction<OfficialTaskExtractorConfig>>
  setOfficialTaskExtractorTomlDraft: Dispatch<SetStateAction<string>>
}

/**
 * Saves Settings › Vault, each section on its own (CW9, ST4): an invalid extractor draft or
 * current user never stops the system prompt from saving. Each section's error or "saved" line
 * goes to its own status (vaultSettingsSaveStatus.ts), shown under its field. Resolves false
 * when any edited section could not be saved, so the autosave stops until the next edit.
 */
export async function saveSystemPromptSettingWith(ctx: SaveSystemPromptSettingContext): Promise<boolean> {
  if (!ctx.workspaceReady) return true
  const results = [await saveExtractorSection(ctx), await saveVaultSettingsSections(ctx)]
  return results.every(Boolean)
}

function sectionSaved(root: string, section: VaultSettingsSection) {
  setVaultSettingsSectionStatus(root, section, { kind: 'saved', message: vaultSettingsSectionSavedMessage[section] })
}

function sectionFailed(root: string, section: VaultSettingsSection, message: string) {
  setVaultSettingsSectionStatus(root, section, { kind: 'error', message })
  return false
}

async function saveExtractorSection(ctx: SaveSystemPromptSettingContext): Promise<boolean> {
  if (ctx.officialTaskExtractorTomlDraft === serializeOfficialTaskExtractorConfig(ctx.officialTaskExtractorConfig)) {
    clearVaultSettingsSectionError(ctx.vaultPath, 'extractor')
    return true
  }
  const problem = officialTaskExtractorConfigProblem(ctx.officialTaskExtractorTomlDraft)
  const extractorConfig = problem ? null : parseOfficialTaskExtractorConfig(ctx.officialTaskExtractorTomlDraft)
  if (!extractorConfig) return sectionFailed(ctx.vaultPath, 'extractor', problem ?? 'The task extractor settings have an error.')
  try {
    const saved = await saveOfficialTaskExtractorConfig(ctx.vaultPath, extractorConfig, ctx.officialTaskExtractorConfig)
    if (saved.written) {
      ctx.setOfficialTaskExtractorConfig(saved.config)
      ctx.setOfficialTaskExtractorTomlDraft(saved.content)
    }
    sectionSaved(ctx.vaultPath, 'extractor')
    return true
  } catch (error) {
    return sectionFailed(ctx.vaultPath, 'extractor', userFacingError(error, { action: 'save the task extractor settings' }))
  }
}

/** The system prompt (settings.yaml) and the current user (device-local), each saved and reported on its own. */
async function saveVaultSettingsSections(ctx: SaveSystemPromptSettingContext): Promise<boolean> {
  const root = ctx.vaultPath
  let next = ctx.vaultSettings
  let ok = true
  if (ctx.systemPromptDraft !== ctx.vaultSettings.systemPrompt) {
    try {
      // Only the field this form edits, over settings.yaml as it is now: a value the app's copy
      // holds from vault open (the Learn card scheduler, changed since from Learn or by a sync)
      // is never written back over the file.
      const onDisk = await patchVaultSettings(root, { systemPrompt: ctx.systemPromptDraft })
      next = { ...onDisk, currentUserId: next.currentUserId }
      sectionSaved(root, 'systemPrompt')
    } catch (error) {
      ok = sectionFailed(root, 'systemPrompt', userFacingError(error, { action: 'save the system prompt' }))
    }
  } else {
    clearVaultSettingsSectionError(root, 'systemPrompt')
  }
  if (ctx.currentUserDraftInvalid) {
    // The field shows its own "Choose a person from this vault." (aria-describedby); nothing is saved.
    clearVaultSettingsSectionError(root, 'currentUser')
    ok = false
  } else if (ctx.currentUserDraftId !== ctx.vaultSettings.currentUserId) {
    try {
      // The synced file never carries the current user; that value is device-local.
      await saveCurrentUserForVault(vaultSettingsKeyFor(next, root), ctx.currentUserDraftId)
      next = { ...next, currentUserId: ctx.currentUserDraftId }
      // The draft holds the person's id (KIND-3); the field shows the current label.
      ctx.setCurrentUserDraft(ctx.currentUserDraftId)
      sectionSaved(root, 'currentUser')
    } catch (error) {
      ok = sectionFailed(root, 'currentUser', userFacingError(error, { action: 'save the current user' }))
    }
  } else {
    clearVaultSettingsSectionError(root, 'currentUser')
  }
  if (next !== ctx.vaultSettings) ctx.setVaultSettings(next)
  return ok
}

export interface ReloadOfficialTaskExtractorContext {
  workspaceReady: boolean
  vaultPath: string
  setOfficialTaskExtractorConfig: Dispatch<SetStateAction<OfficialTaskExtractorConfig>>
  setOfficialTaskExtractorTomlDraft: Dispatch<SetStateAction<string>>
}

/** Reload from file: the draft becomes the file's extractor; a failure is the extractor section's error. */
export async function reloadOfficialTaskExtractorWith(ctx: ReloadOfficialTaskExtractorContext) {
  if (!ctx.workspaceReady) return
  try {
    const extractorConfig = await loadOfficialTaskExtractorConfig(ctx.vaultPath)
    ctx.setOfficialTaskExtractorConfig(extractorConfig)
    ctx.setOfficialTaskExtractorTomlDraft(serializeOfficialTaskExtractorConfig(extractorConfig))
    setVaultSettingsSectionStatus(ctx.vaultPath, 'extractor', null)
  } catch (error) {
    sectionFailed(ctx.vaultPath, 'extractor', userFacingError(error, { action: 'read the task extractor settings' }))
  }
}
