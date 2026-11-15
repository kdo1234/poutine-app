import type { ReactNode } from 'react'
import type { ShownEmbeddingStatus } from '../app/backgroundEmbeddingPolicy'
import type { PairedOllamaDeviceRow } from '../app/remoteOllamaModels'
import type { SettingsSecurityActions } from '../app/settingsSecurityActions'
import type { AppThemePreference, LayoutDensity, LockTimeout } from '../app/types'
import type { BiometricType } from '../app/useLockState'
import type { VaultSettingsSectionStatuses } from '../app/vaultSettingsSaveStatus'
import type { MlxModelEntry, ModelAvailabilityResolver } from '../domain/modelAvailability'
import type { ModelConfig, TranscriptBackend, TranscriptLanguage } from '../domain/types'
import type { PoutineAppCommandId } from '../platform/appCommandTypes'
import type {
  BackupFolderInfo,
  BackupFolderPickResult,
  GitRepoArchiveListResult,
  GitRepoArchiveSaved,
  GitRepoRestoreResult,
  VaultArchiveOperationEvent,
} from '../platform/gitPlatformTypes'
import type { SecurityPostureResult } from '../platform/hostIntegrationTypes'
import type { OllamaModelInventory } from '../services/ai'

export type SettingsPanelProps = {
  workspaceReady: boolean
  /** The vault's read model (Tracker mirror project picker). */
  vaultPath: string
  onChooseVault: () => void
  onCreateGitArchive: (options?: { password?: string }) => Promise<GitRepoArchiveSaved>
  onListGitArchives: () => Promise<GitRepoArchiveListResult>
  onExtractGitArchive: (archivePath: string, options?: { password?: string }) => Promise<GitRepoArchiveSaved>
  /** SY9: `password` (the backup password field) encrypts the safety backup when the latest backup is encrypted. */
  onRestoreGitArchiveExtract: (extractPath: string, options?: { password?: string }) => Promise<GitRepoRestoreResult>
  onRestoreGitArchiveExtractFresh: (extractPath: string, options?: { password?: string }) => Promise<GitRepoRestoreResult>
  onDeleteGitArchiveItem: (itemPath: string) => Promise<{ ok: true }>
  onOpenGitArchiveItem?: (itemPath: string) => Promise<{ ok: true }>
  /** Reveals a restore's leftovers folder (absolute); absent where the platform reveals no files. */
  onShowRestoreLeftovers?: (folder: string) => Promise<void>
  onPickBackupFolder?: () => Promise<BackupFolderPickResult>
  onGetBackupFolderInfo?: () => Promise<{ path: string; type: string } | null>
  onClearCustomBackupFolder?: () => Promise<BackupFolderInfo | null>
  onBackupProgress?: (callback: (data: { message: string }) => void) => () => void
  onExtractProgress?: (callback: (data: { message: string }) => void) => () => void
  onRestoreProgress?: (callback: (data: { message: string }) => void) => () => void
  /** iOS: the process's one backup or extract, whichever window started it (APP-5). */
  onArchiveOperation?: (callback: (operation: VaultArchiveOperationEvent) => void) => () => void
  onCancelBackupOperation?: () => Promise<void>
  selectedModel: ModelConfig
  ollamaBaseUrl: string
  availableModels: ModelConfig[]
  /** Why a model cannot run right now, '' when it can; a not-ready row is greyed with its setup step. */
  modelReadinessReason: (model: ModelConfig) => string
  modelOptionLabel: (model: ModelConfig) => string
  modelAvailability: ModelAvailabilityResolver
  onSelectModel: (model: ModelConfig) => void
  onOllamaBaseUrlChange: (baseUrl: string) => void
  ollamaInventoryStatus: string
  ollamaInventory: OllamaModelInventory | null
  ollamaInventoryError: string
  /** iPhone/iPad: the paired devices and whether each shares its Ollama. */
  pairedOllamaDevices: PairedOllamaDeviceRow[]
  onRefreshOllama: () => void
  embeddingModel: string
  onEmbeddingModelChange: (model: string) => void
  embeddingStatus?: ShownEmbeddingStatus
  onRebuildEmbeddings?: () => void
  /** Consent to send vault text to the (remote) embedding Ollama host; a loopback host needs none. */
  backgroundEmbeddingConsent?: boolean
  onBackgroundEmbeddingConsentChange?: (consent: boolean) => void
  openParallelRequests: number
  activeBackgroundJobCount: number
  mlxModels: MlxModelEntry[]
  onDownloadMlx: (modelId: string) => void
  onCancelMlx: (modelId: string) => void
  onDeleteMlx: (modelId: string) => void
  recoveryMessage: string
  vaultConfigFileErrors: readonly { path: string; message: string }[]
  onRunCommand: (commandId: PoutineAppCommandId) => void
  theme: AppThemePreference
  onSelectTheme: (id: AppThemePreference) => void
  layoutDensity: LayoutDensity
  onSelectLayoutDensity: (id: LayoutDensity) => void
  fontScalePercent: number
  onSelectFontScalePercent: (percent: number) => void
  onResetViewState: () => void
  currentUserField: ReactNode
  systemPromptDraft: string
  onSystemPromptChange: (value: string) => void
  systemPromptDictation: ReactNode
  settingsSavedMessage: string
  /** Each Settings › Vault section's own save result (CW9): an error under its field, or its "saved" line. */
  settingsSectionStatuses?: VaultSettingsSectionStatuses
  officialExtractorDraft: string
  onOfficialExtractorChange: (value: string) => void
  onReloadOfficialExtractor: () => void
  /** Opens a vault file in the editable raw file panel (FR60: Open file for a settings file that can't be read). */
  onOpenVaultFile?: (title: string, path: string) => void
  transcriptBackend: TranscriptBackend
  onSelectTranscriptBackend: (id: TranscriptBackend) => void
  transcriptLanguage: TranscriptLanguage
  onSelectTranscriptLanguage: (id: TranscriptLanguage) => void
  transcriptOnDeviceOnly: boolean
  onTranscriptOnDeviceOnlyChange: (enabled: boolean) => void
  lockEnabled?: boolean
  onLockEnabledChange?: (enabled: boolean) => void
  lockTimeout?: LockTimeout
  onLockTimeoutChange?: (timeout: LockTimeout) => void
  biometricType?: BiometricType
  onGetSecurityPosture?: () => Promise<SecurityPostureResult | null>
  onOpenFileVaultSettings?: SettingsSecurityActions['onOpenFileVaultSettings']
}
