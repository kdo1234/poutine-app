import { createChangeSignal } from '../domain/externalStore'
import { useSyncExternalStore } from 'react'

/**
 * Settings › Vault saves each of its sections on its own (CW9, ST4): a section's error is shown
 * under its field (FieldError, aria-describedby), never in File Errors, and its success is its
 * own line ("System prompt saved."). One window has one Settings panel, so this is one status
 * per vault root, written only by the settings actions (src/app/settingsActions.ts).
 */
export type VaultSettingsSection = 'systemPrompt' | 'currentUser' | 'extractor'
export type VaultSettingsSectionStatus = { kind: 'saved' | 'error'; message: string }
export type VaultSettingsSectionStatuses = Partial<Record<VaultSettingsSection, VaultSettingsSectionStatus>>

export const vaultSettingsSectionSavedMessage: Record<VaultSettingsSection, string> = {
  systemPrompt: 'System prompt saved.',
  currentUser: 'Current user saved.',
  extractor: 'Task extractor saved.',
}

const noStatuses: VaultSettingsSectionStatuses = {}
let current: { root: string; sections: VaultSettingsSectionStatuses } = { root: '', sections: noStatuses }
const changes = createChangeSignal()

/** Sets (or, with null, clears) one section's status for the vault at `root`; another vault's statuses are dropped. */
export function setVaultSettingsSectionStatus(root: string, section: VaultSettingsSection, status: VaultSettingsSectionStatus | null) {
  const sections = { ...(current.root === root ? current.sections : noStatuses) }
  if (status) sections[section] = status
  else delete sections[section]
  current = { root, sections }
  changes.notify()
}

/** Clears a section's saved line once its field is edited again (an error stays until its field is fixed). */
export function clearVaultSettingsSectionSaved(root: string, section: VaultSettingsSection) {
  if (current.root === root && current.sections[section]?.kind === 'saved') setVaultSettingsSectionStatus(root, section, null)
}

/** Clears a section's error once its field no longer has the problem (a saved line stays). */
export function clearVaultSettingsSectionError(root: string, section: VaultSettingsSection) {
  if (current.root === root && current.sections[section]?.kind === 'error') setVaultSettingsSectionStatus(root, section, null)
}

export function vaultSettingsSectionStatuses(root: string): VaultSettingsSectionStatuses {
  return current.root === root ? current.sections : noStatuses
}

function subscribe(listener: () => void) {
  return changes.subscribe(listener)
}

export function useVaultSettingsSectionStatuses(root: string): VaultSettingsSectionStatuses {
  return useSyncExternalStore(subscribe, () => vaultSettingsSectionStatuses(root))
}

/** Test seam. */
export function resetVaultSettingsSectionStatusesForTest() {
  current = { root: '', sections: noStatuses }
}
