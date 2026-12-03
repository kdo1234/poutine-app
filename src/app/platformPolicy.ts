import { useMemo } from 'react'
import { getDeviceClass, isDesktopDeviceClass, type DeviceClass } from './deviceClass'
import { useDeviceClass } from './deviceClassContext'
import { platformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { isNativePlatformAvailable, isNativePluginAvailable } from '../platform/nativePluginAvailability'
import { platformCapabilitiesFor, type PlatformCapabilities, type PlatformCapabilityName } from '../platform/platformCapabilities'
import { generatedPlatformCapabilities } from '../domain/poutineRules'
import { isMobileBuild, shouldUseDesktopMlxBridge } from '../domain/mobileBuild'

export type { PlatformCapabilities, PlatformCapabilityName }
export { isNativePlatformAvailable }

export type ObjectHeaderMode = 'desktop' | 'phone-web' | 'native-phone-hidden'
export type WorkspaceTabsMode = 'grouped-tabs' | 'phone-single-panel'
/**
 * Note editor layout (N1): `'notes'` is the touch layout on iPhone and iPad (round checklist
 * circles, the details line under the title, tap below the text for the caret, 44 pt section
 * toggles); `'toolbar'` is the Mac's. Which toolbar shows is `NoteEditorToolbar`, apart from it.
 */
export type NoteEditorChrome = 'toolbar' | 'notes'
/**
 * The note editor's toolbar (docs/ui-component-strategy.md "Note Editor Toolbar"): `'bar'`, the top
 * toolbar, on the Mac and the iPad; `'pill'`, the strip above the keyboard plus the bottom bar, on
 * the iPhone. An iPad window narrower than an iPhone gets the pill too (`useNoteEditorToolbar`).
 */
export type NoteEditorToolbar = 'bar' | 'pill'

/** The capability report for this device class, from platform-capabilities.yaml. Native mobile also requires the owning plugin. */
export function platformCapabilities(deviceClass: DeviceClass = getDeviceClass()): PlatformCapabilities {
  return platformCapabilitiesFor(deviceClass)
}

export type PlatformUiPolicy = {
  deviceClass: DeviceClass
  isMac: boolean
  isWindows: boolean
  isMobile: boolean
  isPhone: boolean
  isIPad: boolean
  isNativePhoneChrome: boolean
  objectActionsUsePhoneOverflow: boolean
  objectHeaderMode: ObjectHeaderMode
  workspaceTabsMode: WorkspaceTabsMode
  noteEditorChrome: NoteEditorChrome
  noteEditorToolbar: NoteEditorToolbar
  supportsWorkspaceTabLongPressMenu: boolean
  supportsExpandedPanelSwipe: boolean
  /** From platform-capabilities.yaml: this device shows several panel groups at once. */
  supportsMultiplePanelGroups: boolean
  /** From platform-capabilities.yaml: this device draws paper ink. */
  canEditPaperInk: boolean
  /** From platform-capabilities.yaml: remote git sync is on (LAN pairing is a separate flag). */
  sync: boolean
  /** From platform-capabilities.yaml: Settings may restart the local Ollama app. */
  canRestartOllama: boolean
  /**
   * Whether a person pill inside a list row is its own "open person" button (Mac only).
   * On touch (iPhone, iPad) the whole row is one tap target: a 21–23 pt pill inside the row
   * was a mis-tap trap, a button nested in the row's button, and its always-shown hover
   * arrow hung under the pill over the next line.
   */
  previewRowPeopleOpenable: boolean
  /**
   * Task list view modes this device can render. Board is drag-and-drop between columns
   * (Mac only); Calendar is a month grid (Mac and iPad; iPhone uses the Calendar panel).
   * Modes a device cannot show are not offered, instead of silently showing the list.
   */
  taskListModes: { board: boolean; calendar: boolean }
  capabilities: PlatformCapabilities
  sidebar: {
    showPhoneMenuTrigger: boolean
    showIpadCommandPaletteButton: boolean
    showIPadPowerDimToggle: boolean
    showBrowserExtensionActions: boolean
    showMacWindowControls: boolean
    makeVaultRowNavigable: boolean
  }
}

/**
 * APP-3 named capability: who drives automatic LAN sync on this host. It is always
 * native and once per process (APP-5), never a web view, so it runs once however
 * many windows are open; the Sync panel defers its own auto-initiation to it.
 * - `desktop-helper`: the Mac LAN helper process (its always-on LanConnectionManager
 *   syncs on connect/headsChanged and pushes local commits).
 * - `mobile-runtime`: the iOS app's per-process `LanSyncRuntime`, whose engines do the same.
 * - `none`: no LAN sync on this host (browser preview, the Android MVP).
 */
export type LanSyncBackgroundDriver = 'desktop-helper' | 'mobile-runtime' | 'none'

export type PlatformRuntimePolicy = {
  isMobileBuild: boolean
  capabilities: PlatformCapabilities
  lanSyncBackgroundDriver: LanSyncBackgroundDriver
  appSettings: Pick<PlatformApi, 'readAppSettings' | 'writeAppSettings'> | null
  vaultPicker: Pick<PlatformApi, 'chooseVault'> | null
  /** Desktop only: reveal the open vault folder in Finder. */
  vaultRevealer: Required<Pick<PlatformApi, 'revealVault'>> | null
  /** Desktop only: "Create vault" at a default location. Mobile auto-creates its vault. */
  vaultCreator: Required<Pick<PlatformApi, 'createVault'>> & Pick<PlatformApi, 'defaultNewVaultLocation'> | null
  vaultEvents: Pick<PlatformApi, 'onVaultChanged' | 'onVaultReplaced' | 'onPrimaryVaultChanged' | 'onLanSyncEvent'> | null
  vaultFileWatcher: Pick<PlatformApi, 'watchVault' | 'unwatchVault'> | null
  desktopMlx: PlatformApi['mlx'] | null
  shouldUseMobileMlxRuntime: boolean
  shouldUseDesktopMlxBridge: boolean
  hostWindowControls: {
    canSetAlwaysOnTop: boolean
    canReopenApp: boolean
  }
}

export function platformUiPolicy(deviceClass: DeviceClass = getDeviceClass()): PlatformUiPolicy {
  const isMac = deviceClass === 'mac'
  const isPhone = deviceClass === 'iphone'
  const isIPad = deviceClass === 'ipad'
  const isWindows = deviceClass === 'windows'
  const isDesktop = isDesktopDeviceClass(deviceClass)
  const isMobile = !isDesktop
  const isNativePhoneChrome = isPhone && isNativePlatformAvailable()
  const isMobileBuild = mobileBuildPolicy()
  const declared = generatedPlatformCapabilities(deviceClass)
  return {
    deviceClass,
    isMac,
    isWindows,
    isMobile,
    isPhone,
    isIPad,
    isNativePhoneChrome,
    objectActionsUsePhoneOverflow: isPhone,
    objectHeaderMode: isPhone ? (isNativePhoneChrome ? 'native-phone-hidden' : 'phone-web') : 'desktop',
    workspaceTabsMode: isPhone ? 'phone-single-panel' : 'grouped-tabs',
    noteEditorChrome: isMobile ? 'notes' : 'toolbar',
    noteEditorToolbar: isPhone ? 'pill' : 'bar',
    supportsWorkspaceTabLongPressMenu: isIPad,
    supportsExpandedPanelSwipe: isIPad,
    supportsMultiplePanelGroups: declared.supportsMultiplePanelGroups,
    canEditPaperInk: declared.canEditPaperInk,
    sync: declared.sync,
    canRestartOllama: declared.ollamaAppRestart,
    previewRowPeopleOpenable: !isMobile,
    taskListModes: { board: isDesktop, calendar: !isPhone },
    capabilities: platformCapabilities(deviceClass),
    sidebar: {
      showPhoneMenuTrigger: isPhone,
      showIpadCommandPaletteButton: isIPad || isDesktop,
      showIPadPowerDimToggle: isIPad && isMobileBuild,
      showBrowserExtensionActions: isDesktop && declared.browserClip,
      showMacWindowControls: isMac,
      makeVaultRowNavigable: isMobile,
    },
  }
}

export function currentPlatformUiPolicy(): PlatformUiPolicy {
  return platformUiPolicy(getDeviceClass())
}

export function usePlatformUiPolicy(): PlatformUiPolicy {
  const deviceClass = useDeviceClass()
  return useMemo(() => platformUiPolicy(deviceClass), [deviceClass])
}

export function hostBridge(): PlatformApi | null {
  return typeof window === 'undefined' ? null : window.poutine ?? null
}

/**
 * The Electron host bridge on the desktop build; null on the mobile build or
 * when no bridge is installed (browser preview). Feature code asks this
 * instead of inferring "Electron" from `window.poutine` itself (APP-3).
 */
export function desktopHostBridge(): PlatformApi | null {
  return mobileBuildPolicy() ? null : hostBridge()
}

/**
 * Whether the Capacitor native bridge reports this host as a native
 * (iOS/Android) shell, as opposed to a web/Electron preview. This is the
 * single place that reads `Capacitor.isNativePlatform()` — other modules
 * that need this (e.g. `src/platform/iosNativeChrome.ts`) call this instead
 * of re-deriving the same global check.
 */
/**
 * Quick capture (Q1) needs the native outbox: unlike the other capabilities
 * it is off on non-native hosts (there is no outbox to write to).
 */
export function quickCaptureAvailable(): boolean {
  return isNativePlatformAvailable() && platformCapabilities().quickCapture
}

function mobileBuildPolicy(): boolean {
  return isMobileBuild()
}

/**
 * Which side drives background LAN sync (APP-3). The desktop host is the one
 * whose bridge can configure the LAN helper process; this is the single place
 * that reads that bridge to decide it — feature code asks for the capability.
 */
export function lanSyncBackgroundDriver(api: Pick<PlatformApi, 'lanSyncConfigure'> | null = platformApi()): LanSyncBackgroundDriver {
  if (typeof api?.lanSyncConfigure === 'function') return 'desktop-helper'
  if (mobileBuildPolicy() && isNativePlatformAvailable() && isNativePluginAvailable('PoutineLanSync')) return 'mobile-runtime'
  return 'none'
}

export function lanSyncHelperDrivesBackgroundSync(api: Pick<PlatformApi, 'lanSyncConfigure'> | null = platformApi()): boolean {
  return lanSyncBackgroundDriver(api) === 'desktop-helper'
}

export function platformRuntimePolicy(): PlatformRuntimePolicy {
  const api = platformApi()
  const host = hostBridge()
  const mobileBuild = mobileBuildPolicy()
  return {
    isMobileBuild: mobileBuild,
    capabilities: platformCapabilities(),
    lanSyncBackgroundDriver: lanSyncBackgroundDriver(api),
    appSettings: api,
    vaultPicker: api?.chooseVault ? api : null,
    vaultRevealer: !mobileBuild && host?.revealVault ? { revealVault: host.revealVault } : null,
    vaultCreator: !mobileBuild && host?.createVault ? { createVault: host.createVault, defaultNewVaultLocation: host.defaultNewVaultLocation } : null,
    vaultEvents: api,
    vaultFileWatcher: host?.watchVault || host?.unwatchVault ? host : null,
    desktopMlx: mobileBuild ? null : host?.mlx ?? null,
    shouldUseMobileMlxRuntime: mobileBuild,
    shouldUseDesktopMlxBridge: shouldUseDesktopMlxBridge(),
    hostWindowControls: {
      canSetAlwaysOnTop: Boolean(host?.setAlwaysOnTop),
      canReopenApp: Boolean(host?.reopenApp),
    },
  }
}

/** True when this host offers the desktop "Create vault" flow (never on mobile). */
export function canCreateVault(): boolean {
  return Boolean(platformRuntimePolicy().vaultCreator)
}

