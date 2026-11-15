import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { readRawSetting, readSetting } from '../domain/settings/readSetting'
import { platformApi } from '../platform/platformApi'
import { mobileBootDownloadModelId } from './defaultModelPolicy'
import { readDeviceMemory } from './deviceMemory'
import { mlxModelStateView } from '../domain/mlxModelState'
import {
  lockEnabledFromSettings,
  lockTimeoutFromSettings,
  modelFromSettings,
  staleSavedModel,
  ollamaBaseUrlFromSettings,
  embeddingModelFromSettings,
  fontScalePercentFromSettings,
  layoutDensityFromSettings,
  notificationsEnabledFromSettings,
  persistedTabLayoutFromSettings,
  persistedTabCount,
  defaultSidebarWidthForLayoutDensity,
  themeFromSettings,
  transcriptBackendFromSettings,
  transcriptLanguageFromSettings,
  transcriptOnDeviceOnlyFromSettings,
  defaultWorkspaceSplitPercent,
} from './appState'
import { normalizeAppSettingsWithVaultIdentity, tabLayoutFromSavedGroups, type VaultRecord } from '../platform/vaultIdentity'
import type { BrowserExtensionStatus, MacShareExtensionStatus } from '../platform/hostIntegrationTypes'
import { isMobileBuild, isMobileDeviceClass, knownDeviceClass, type DeviceClass } from './deviceClass'
import { recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import { vaultSetupFailedEntry, type ShowAppError } from '../services/vaultFileErrorMessage'
import { assertMobileMlxMemoryAvailable, MobileMlxOutOfMemoryError } from '../services/aiCore'
import { poutineRuntimeLogger } from '../services/logger'
import { createAppSettingsPatchTracker, subscribeAppSettingsChanged, type AppSettingsPatchTracker } from '../services/appSettingsPatch'
import { applyAppSettingsChange, persistedPreferenceValues, type AppSettingsBroadcastSinks } from './appSettingsBroadcast'
import type { PersistedTabLayout } from './types'
import { publishAppNotice } from './appNoticeStore'
import { staleSavedModelNotice, tabRestoreNotice } from '../domain/appNotices'

/** The boot's sinks: the shared preference setters a broadcast also feeds, and the window's own. */
export interface UseAppSettingsBootDeps extends AppSettingsBroadcastSinks {
  /**
   * Resolves once the device class is authoritative (native getDeviceKind() on
   * mobile). `deviceClass` above may still be the screen-size guess at first
   * render; the persisted model selection is resolved against this instead.
   */
  resolveDeviceClass?: () => Promise<DeviceClass>
  // Sinks for settings → app state
  setWindowId: (id: string) => void
  setVaultId: (id: string) => void
  setVaultRegistry: Dispatch<SetStateAction<Record<string, VaultRecord>>>
  onLockSettingsLoaded?: (lockEnabled: boolean, lockTimeout: ReturnType<typeof lockTimeoutFromSettings>) => void
  setBrowserExtensionStatus: (status: BrowserExtensionStatus | null) => void
  setMacShareExtensionStatus: (status: MacShareExtensionStatus | null) => void
  setSidebarWidth: (value: number) => void
  /** The window's saved sidebar collapse (Y7), through the iPad compact owner (ipadCompactSidebar.ts). */
  restoreSidebarCollapsed: (collapsed: boolean) => void
  setWorkspaceSplitPercent: (value: number) => void
  showAppError: ShowAppError
  // Sentinels for "user changed before settings loaded"
  themeChangedBeforeSettingsLoadRef: MutableRefObject<boolean>
  selectedModelChangedBeforeSettingsLoadRef: MutableRefObject<boolean>
  transcriptBackendChangedBeforeSettingsLoadRef: MutableRefObject<boolean>
  transcriptLanguageChangedBeforeSettingsLoadRef: MutableRefObject<boolean>
  transcriptOnDeviceOnlyChangedBeforeSettingsLoadRef: MutableRefObject<boolean>
  notificationsChangedBeforeSettingsLoadRef: MutableRefObject<boolean>
  /** Opens the saved tabs next to the open ones; returns the ids it opened (the restore's Undo closes them). */
  applySavedTabLayoutRef: MutableRefObject<(layout: PersistedTabLayout, splitPercent: number | undefined, onRestored: (panelIds: readonly string[]) => void) => void>
}

export interface UseAppSettingsBootResult {
  appSettingsLoadedRef: MutableRefObject<boolean>
  /** What this window last wrote or heard per key, so its saves send only changed keys (ST1). */
  appSettingsPatchTracker: AppSettingsPatchTracker
  tabLayoutPersistenceReady: boolean
}

export function useAppSettingsBoot(deps: UseAppSettingsBootDeps): UseAppSettingsBootResult {
  const appSettingsLoadedRef = useRef(false)
  const [tabLayoutPersistenceReady, setTabLayoutPersistenceReady] = useState(false)
  const [appSettingsPatchTracker] = useState(createAppSettingsPatchTracker)
  const depsRef = useRef(deps)
  useEffect(() => { depsRef.current = deps })

  // One-time settings load on mount.
  useEffect(() => {
    let disposed = false
    async function loadAppSettings() {
      try {
        const api = platformApi()
        const [settings, modelDeviceClass] = await Promise.all([
          api?.readAppSettings?.() ?? window.poutine?.readAppSettings?.(),
          (deps.resolveDeviceClass ?? knownDeviceClass)(),
        ])
        if (disposed) return
        const nextWindowId = typeof settings?.windowId === 'string' ? settings.windowId : ''
        const settingsWithVaultIdentity = normalizeAppSettingsWithVaultIdentity(settings, { windowId: nextWindowId || undefined })
        const vaults = readSetting(settingsWithVaultIdentity, 'vaults')
        const windows = readSetting(settingsWithVaultIdentity, 'windows')
        const lastActiveVaultId = readSetting(settingsWithVaultIdentity, 'lastActiveVaultId') ?? ''
        const nextVaultId = typeof settings?.vaultId === 'string' && vaults[settings.vaultId]
          ? settings.vaultId
          : nextWindowId && windows[nextWindowId]?.vaultId
            ? windows[nextWindowId].vaultId
            : lastActiveVaultId
        const windowSession = nextWindowId ? windows[nextWindowId] : undefined
        if (nextWindowId) deps.setWindowId(nextWindowId)
        deps.setVaultId(nextVaultId || '')
        deps.setVaultRegistry(vaults)
        deps.setUsageTotals(readSetting(settingsWithVaultIdentity, 'usageTotals'))
        if (!deps.themeChangedBeforeSettingsLoadRef.current) deps.setTheme(themeFromSettings(readSetting(settingsWithVaultIdentity, 'theme')))
        const nextLayoutDensity = layoutDensityFromSettings(readSetting(settingsWithVaultIdentity, 'layoutDensity', { deviceClass: deps.deviceClass }), deps.deviceClass)
        deps.setLayoutDensity(nextLayoutDensity)
        deps.setFontScalePercent(fontScalePercentFromSettings(readSetting(settingsWithVaultIdentity, 'fontScalePercent')))
        deps.setOllamaBaseUrl(ollamaBaseUrlFromSettings(readSetting(settingsWithVaultIdentity, 'ollamaBaseUrl')))
        deps.setEmbeddingModel(embeddingModelFromSettings(readSetting(settingsWithVaultIdentity, 'embeddingModel')))
        if (!deps.selectedModelChangedBeforeSettingsLoadRef.current) {
          // Resolved against the authoritative device class: a fresh install or a
          // stale saved id gets THIS device's default; a valid saved selection is
          // kept as-is and never swapped for another device class's default.
          const availableBytes = isMobileDeviceClass(modelDeviceClass)
            ? (await readDeviceMemory('ios')).availableBytes ?? null
            : null
          const storedModel = readRawSetting(settingsWithVaultIdentity, 'selectedModel')
          const nextSelectedModel = modelFromSettings(storedModel, modelDeviceClass, undefined, availableBytes)
          deps.setSelectedModel(nextSelectedModel)
          const stale = staleSavedModel(storedModel)
          if (stale && stale.replacement.provider === nextSelectedModel.provider && stale.replacement.model === nextSelectedModel.model) {
            publishAppNotice(staleSavedModelNotice(stale.saved, stale.replacement.model))
          }
          const bootDownloadModelId = mobileBootDownloadModelId(nextSelectedModel, modelDeviceClass, availableBytes)
          if (bootDownloadModelId) void downloadDefaultMobileModel(bootDownloadModelId)
        }
        if (!deps.transcriptBackendChangedBeforeSettingsLoadRef.current) deps.setTranscriptBackend(transcriptBackendFromSettings(readSetting(settingsWithVaultIdentity, 'transcriptBackend', { deviceClass: deps.deviceClass }), deps.deviceClass))
        if (!deps.transcriptLanguageChangedBeforeSettingsLoadRef.current) deps.setTranscriptLanguage(transcriptLanguageFromSettings(readSetting(settingsWithVaultIdentity, 'transcriptLanguage')))
        if (!deps.transcriptOnDeviceOnlyChangedBeforeSettingsLoadRef.current) deps.setTranscriptOnDeviceOnly(transcriptOnDeviceOnlyFromSettings(readSetting(settingsWithVaultIdentity, 'transcriptOnDeviceOnly')))
        if (!deps.notificationsChangedBeforeSettingsLoadRef.current) deps.setNotificationsEnabled(notificationsEnabledFromSettings(readSetting(settingsWithVaultIdentity, 'notificationsEnabled')))
        deps.onLockSettingsLoaded?.(
          lockEnabledFromSettings(readSetting(settingsWithVaultIdentity, 'lockEnabled')),
          lockTimeoutFromSettings(readSetting(settingsWithVaultIdentity, 'lockTimeout')),
        )
        // This window's sidebar as it was left (Y7); the content measures its width again once it shows.
        deps.setSidebarWidth(windowSession?.sidebar?.width ?? defaultSidebarWidthForLayoutDensity(nextLayoutDensity))
        if (windowSession?.sidebar) deps.restoreSidebarCollapsed(windowSession.sidebar.collapsed)
        const storedWorkspaceSplitPercent = defaultWorkspaceSplitPercent
        deps.setWorkspaceSplitPercent(storedWorkspaceSplitPercent)
        const restoredLayout = persistedTabLayoutFromSettings(windowSession ? tabLayoutFromSavedGroups(windowSession.groups, windowSession.vaultId || nextVaultId || '') : null)
        const restoredTabCount = restoredLayout ? persistedTabCount(restoredLayout) : 0
        recordRuntimeDiagnostic({
          category: 'tabs',
          event: 'app_settings_boot_restore_decision',
          details: {
            deviceClass: deps.deviceClass,
            isMobileBuild: isMobileBuild(),
            requestedWindowId: nextWindowId,
            selectedVaultId: nextVaultId || '',
            windowSessionFound: Boolean(windowSession),
            windowSessionGroupCount: windowSession?.groups?.length ?? 0,
            restoredTabCount,
            action: restoredLayout ? 'apply_immediately' : 'no_restorable_tabs',
          },
        })
        // The saved tabs open at once on every platform (D-SJ3), next to any tab opened meanwhile;
        // on the desktop a notice offers Undo, which closes only the tabs the restore opened.
        if (restoredLayout) {
          const showUndo = !isMobileBuild()
          deps.applySavedTabLayoutRef.current(restoredLayout, storedWorkspaceSplitPercent, (restoredPanelIds) => {
            if (showUndo && restoredPanelIds.length > 0) publishAppNotice(tabRestoreNotice(restoredPanelIds))
          })
        }
        appSettingsPatchTracker.remember(persistedPreferenceValues(settings))
        appSettingsLoadedRef.current = true
        setTabLayoutPersistenceReady(true)
        // Optional probes, outside the critical path: neither is waited for (the clipper status reads its
        // pairing code from the secret store, which can wait on a Keychain prompt), and a failing one never
        // resets or saves settings (ST2).
        const probe = <T,>(read: (() => Promise<T>) | undefined, apply: (value: T) => void) => {
          if (!read) return
          void (async () => {
            const pending = read()
            let value: Awaited<typeof pending>
            try {
              value = await pending
            } catch (error: unknown) {
              return poutineRuntimeLogger.exception('settings.extension_status_failed', error, {})
            }
            if (!disposed) apply(value)
          })()
        }
        probe(window.poutine?.browserExtensionStatus, deps.setBrowserExtensionStatus)
        probe(window.poutine?.macShareExtensionStatus, deps.setMacShareExtensionStatus)
      } catch (error) {
        if (disposed) return
        // Fail closed (ST2): the settings could not be read, so nothing is saved (app-settings
        // persistence stays unarmed and, with no window id, the tab layout is not written), the
        // error is shown, and the lock counts as on. The shell still finishes booting.
        deps.onLockSettingsLoaded?.(true, lockTimeoutFromSettings(undefined))
        deps.showAppError(vaultSetupFailedEntry(error), { supersedes: 'setup' })
        setTabLayoutPersistenceReady(true)
      }
    }
    void loadAppSettings()
    return () => { disposed = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Settings another window changed (ST1), applied through the boot parsers once this window's own read is in.
  useEffect(() => {
    if (!tabLayoutPersistenceReady) return undefined
    return subscribeAppSettingsChanged((change) => {
      if (appSettingsLoadedRef.current) applyAppSettingsChange(change, depsRef.current, appSettingsPatchTracker)
    })
  }, [appSettingsPatchTracker, tabLayoutPersistenceReady])

  return {
    appSettingsLoadedRef,
    appSettingsPatchTracker,
    tabLayoutPersistenceReady,
  }
}

async function downloadDefaultMobileModel(defaultModelId: string) {
  if (!isMobileBuild()) return
  // Hosts without the local-inference capability (Android MVP) never download.
  const { platformCapabilities } = await import('./platformPolicy')
  if (!platformCapabilities().localInference) return
  try {
    const { PoutineDiagnostics, PoutineMLX } = await import('../platform/capacitorPlatformApi')
    try {
      await assertMobileMlxMemoryAvailable(PoutineDiagnostics, 'mobile_mlx_default_download', defaultModelId)
    } catch (error) {
      if (error instanceof MobileMlxOutOfMemoryError) return
      throw error
    }
    const state = await PoutineMLX.getModelState({ modelId: defaultModelId })
    if (mlxModelStateView(state.state).canDownload) {
      await PoutineMLX.downloadModel({ modelId: defaultModelId })
    }
  } catch (error) {
    poutineRuntimeLogger.exception('mobile_mlx.default_download_failed', error, { modelId: defaultModelId })
  }
}
