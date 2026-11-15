/// <reference types="vite/client" />

declare const __PLATFORM__: string | undefined

type ObjectGitHistoryEntry = import('./platform/gitPlatformTypes').ObjectGitHistoryEntry
type VaultGitHistoryEntry = import('./platform/gitPlatformTypes').VaultGitHistoryEntry
type ObjectGitResult<T> = import('./platform/gitPlatformTypes').ObjectGitResult<T>
type VaultWatchResult = import('./domain/vaultWatch').VaultWatchResult
type GitHistoryPageRequest = import('./platform/gitPlatformTypes').GitHistoryPageRequest
type GitHistoryPage<TEntry> = import('./platform/gitPlatformTypes').GitHistoryPage<TEntry>
type BrowserExtensionStatus = import('./platform/hostIntegrationTypes').BrowserExtensionStatus
type BrowserExtensionBrowser = import('./platform/hostIntegrationTypes').BrowserExtensionBrowser
type BrowserExtensionInstallerResult = import('./platform/hostIntegrationTypes').BrowserExtensionInstallerResult
type MacShareExtensionStatus = import('./platform/hostIntegrationTypes').MacShareExtensionStatus
type MacShareExtensionInstallerResult = import('./platform/hostIntegrationTypes').MacShareExtensionInstallerResult
type PoutineAppCommand = import('./platform/appCommandTypes').PoutineAppCommand
// Single source of truth: src/app/syncBridge.ts. Aliased here (not re-spelled) so
// the global ambient types can never drift from the module types.
type SyncCommand = import('./app/syncBridge').SyncCommand
type SyncEvent = import('./app/syncBridge').SyncEvent
type TimestampedSyncEvent = SyncEvent & {
  receivedAt?: string
  receivedOrder?: number
  /** The event's key in the persisted log map (`lanSyncEvents`), set when this window received it. */
  logId?: string
}
type VaultChangeEvent = {
  root: string
  relativePath: string
  event: 'add' | 'change' | 'unlink'
  source: import('./domain/types').VaultChangeSource
  contentHash?: string
  generation?: number
  mutationId?: string
}

type SaveWindowTabLayoutRequest = import('./platform/windowSessionTypes').SaveWindowTabLayoutRequest
type AppSettingsEntriesChange = import('./platform/appSettingsChange').AppSettingsEntriesChange
type AppSettingsChange = import('./platform/appSettingsChange').AppSettingsChange
type SaveWindowTabLayoutResult = import('./platform/windowSessionTypes').SaveWindowTabLayoutResult
type ResetViewStateRequest = import('./platform/windowSessionTypes').ResetViewStateRequest
type SaveWindowMountedVaultsRequest = import('./platform/windowSessionTypes').SaveWindowMountedVaultsRequest

interface Window {
  poutine?: import('./platform/platformApiTypes').PlatformApi
  poutineTest?: {
    flushDirtyObjects?: () => void | Promise<void>
    getWindowSession: () => {
      windowId: string
      vaultId: string
      vaultPath: string
      sidebarWidth: number
      groups: Array<{
        id: string
        width: number
        activeTabId?: string
        tabs: Array<{ id: string; type: string; objectId?: string }>
      }>
    }
  }
}
