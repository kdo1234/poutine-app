/**
 * The VaultSettingsContext value contract (CH15): the Api types live here so the hooks
 * module and consumers import them without importing the provider module.
 */
import type { Dispatch, SetStateAction } from 'react'
import type { VaultSettings } from '../../services/vaultSettings'
import type { AppErrorEntry, ShowAppError } from '../../services/vaultFileErrorMessage'

export interface VaultSettingsApi {
  vaultPath: string
  vaultSettings: VaultSettings
  setVaultSettings: Dispatch<SetStateAction<VaultSettings>>
  workspaceReady: boolean
  setWorkspaceReady: Dispatch<SetStateAction<boolean>>
  /** Publishes one app error as its own notice (X6). */
  showAppError: ShowAppError
  /** The problem at a path is gone: its app-error notices resolve. */
  /** The config files' load problems as last read (FR60); the notice store keeps them and Settings reads them from it. */
  setVaultConfigFileErrors: (errors: readonly AppErrorEntry[]) => void
  resolveAppErrors: (path: string) => void
  /** The config files' load problems (FR60): Settings disables what they hold. */
}
