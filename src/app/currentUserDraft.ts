import { referenceDraftValueId, unresolvedReferenceText } from '../domain/referenceDraft'
import { serializeOfficialTaskExtractorConfig, type OfficialTaskExtractorConfig } from '../services/taskExtractorConfig'

/**
 * The Settings › Current user field's draft (KIND-3): the picked person's id, or text the
 * user typed and never picked. The id is what saves; unpicked text is invalid and saves
 * nothing (never matched by name). The field shows the id's current label.
 */
export function currentUserDraftState(currentUserDraft: string) {
  return {
    currentUserDraftId: referenceDraftValueId(currentUserDraft, 'person'),
    currentUserDraftInvalid: Boolean(unresolvedReferenceText(currentUserDraft, 'person')),
  }
}

/**
 * The Settings › Vault system-prompt draft after the vault's settings were loaded again.
 * `keepEdits` (a reload of the same vault, e.g. a sync that changed settings.yaml): a draft
 * with an unsaved edit (it differs from the prompt saved before the reload) is kept.
 * `draftAtBootStart` (a vault open): an edit made while that boot was in flight is kept
 * (STORE-4). A vault switch still takes the loaded prompt when the draft was not edited
 * during the new vault's boot.
 */
export function systemPromptDraftAfterLoad(input: {
  draft: string
  savedBefore: string | undefined
  loaded: string
  keepEdits: boolean
  draftAtBootStart?: string
}): string {
  if (input.keepEdits && input.savedBefore !== undefined && input.draft !== input.savedBefore) return input.draft
  if (input.draftAtBootStart !== undefined && input.draft !== input.draftAtBootStart) return input.draft
  return input.loaded
}

/** Whether Settings › Vault holds an edit the saved vault settings and extractor config do not: the system prompt, the picked current user, or the extractor TOML. */
export function vaultSettingsDirty(input: {
  systemPromptDraft: string
  currentUserDraftId: string
  officialTaskExtractorTomlDraft: string
  vaultSettings: { systemPrompt: string; currentUserId: string }
  officialTaskExtractorConfig: OfficialTaskExtractorConfig
}): boolean {
  return input.systemPromptDraft !== input.vaultSettings.systemPrompt
    || input.currentUserDraftId !== input.vaultSettings.currentUserId
    || input.officialTaskExtractorTomlDraft !== serializeOfficialTaskExtractorConfig(input.officialTaskExtractorConfig)
}
