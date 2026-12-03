import { afterEach, describe, expect, it, vi } from 'vitest'
import { generatedPlatformCapabilities } from '../domain/poutineRules'
import { sidebarUtilityRows } from './sidebarRegistry'
import { desktopHostBridge, lanSyncBackgroundDriver, lanSyncHelperDrivesBackgroundSync, platformCapabilities, platformRuntimePolicy, platformUiPolicy, quickCaptureAvailable } from './platformPolicy'

function stubNativeMobileHost(registeredPlugins: string[]) {
  vi.stubGlobal('__PLATFORM__', 'mobile')
  vi.stubGlobal('Capacitor', {
    isNativePlatform: () => true,
    isPluginAvailable: (name: string) => registeredPlugins.includes(name),
  })
}

const iosPlugins = ['PoutineVault', 'PoutineSpeech', 'PoutinePaperEditor', 'PoutineLanSync', 'PoutineMLX', 'PoutineSecurity', 'PoutineCapture']
const androidPlugins = ['PoutineVault', 'Keyboard']

describe('platformUiPolicy', () => {
  it('treats a Windows desktop as a desktop, not a mobile host', () => {
    const policy = platformUiPolicy('windows')
    expect(policy).toMatchObject({ isWindows: true, isMac: false, isMobile: false, taskListModes: { board: true, calendar: true }, noteEditorChrome: 'toolbar' })
    expect(policy.sidebar.showMacWindowControls).toBe(false)
  })

  it('reads the two declared flags per device', () => {
    expect(platformUiPolicy('iphone').supportsMultiplePanelGroups).toBe(false)
    expect(platformUiPolicy('ipad').canEditPaperInk).toBe(true)
    expect(platformUiPolicy('mac')).toMatchObject({ supportsMultiplePanelGroups: true, canEditPaperInk: false })
  })

  it('offers task Board only on Mac and task Calendar on Mac and iPad (U5: no silent list fallback)', () => {
    expect(platformUiPolicy('mac').taskListModes).toEqual({ board: true, calendar: true })
    expect(platformUiPolicy('ipad').taskListModes).toEqual({ board: false, calendar: true })
    expect(platformUiPolicy('iphone').taskListModes).toEqual({ board: false, calendar: false })
  })

  it('gives iPhone and iPad the Notes-style note editor chrome and leaves the Mac toolbar (N1)', () => {
    expect(platformUiPolicy('mac').noteEditorChrome).toBe('toolbar')
    expect(platformUiPolicy('ipad').noteEditorChrome).toBe('notes')
    expect(platformUiPolicy('iphone').noteEditorChrome).toBe('notes')
    expect(platformUiPolicy('mac').noteEditorToolbar).toBe('bar')
    expect(platformUiPolicy('ipad').noteEditorToolbar).toBe('bar')
    expect(platformUiPolicy('iphone').noteEditorToolbar).toBe('pill')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows Power Dim only for the native iPad mobile build', () => {
    expect(platformUiPolicy('ipad').sidebar.showIPadPowerDimToggle).toBe(false)
    expect(platformUiPolicy('iphone').sidebar.showIPadPowerDimToggle).toBe(false)
    expect(platformUiPolicy('mac').sidebar.showIPadPowerDimToggle).toBe(false)

    vi.stubGlobal('__PLATFORM__', 'mobile')

    expect(platformUiPolicy('ipad').sidebar.showIPadPowerDimToggle).toBe(true)
    expect(platformUiPolicy('iphone').sidebar.showIPadPowerDimToggle).toBe(false)
    expect(platformUiPolicy('mac').sidebar.showIPadPowerDimToggle).toBe(false)
  })
})

describe('platformCapabilities', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keeps all capabilities on non-native hosts (desktop, web preview)', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
    expect(platformCapabilities()).toEqual({
      speechCapture: true,
      paperDrawing: true,
      lanSync: true,
      localInference: true,
      secureKeyStorage: true,
      quickCapture: true,
    })
  })

  it('reads platform-capabilities.yaml and hides a control the table turns off', () => {
    expect(generatedPlatformCapabilities('mac')).toMatchObject({
      speechCapture: true,
      lanSync: true,
      sync: true,
      codingAgentSandbox: 'seatbelt',
      fileVault: true,
    })
    expect(generatedPlatformCapabilities('iphone').fileVault).toBe(false)
    expect(generatedPlatformCapabilities('windows')).toMatchObject({
      supportsMultiplePanelGroups: true,
      canEditPaperInk: false,
      lanSync: false,
      codingAgentSandbox: 'unsandboxed',
      fileVault: true,
      sync: true,
    })
    expect(platformCapabilities('mac').lanSync).toBe(true)
    expect(platformCapabilities('windows')).toMatchObject({ lanSync: false, speechCapture: true, localInference: true })
    const hidden = sidebarUtilityRows({ advancedMode: false, activeBackgroundJobCount: 0, capabilities: platformCapabilities('windows') }).flat().map((item) => item.label)
    expect(hidden).not.toContain('Sync')
    const remote = sidebarUtilityRows({ advancedMode: false, activeBackgroundJobCount: 0, capabilities: platformCapabilities('windows'), remoteSync: true }).flat().map((item) => item.label)
    expect(remote).toContain('Sync')
    const shown = sidebarUtilityRows({ advancedMode: false, activeBackgroundJobCount: 0, capabilities: platformCapabilities('mac') }).flat().map((item) => item.label)
    expect(shown).toContain('Sync')
  })

  it('keeps all capabilities on a native mobile host with the full plugin set (iOS)', () => {
    stubNativeMobileHost(iosPlugins)
    expect(platformCapabilities()).toEqual({
      speechCapture: true,
      paperDrawing: true,
      lanSync: true,
      localInference: true,
      secureKeyStorage: true,
      quickCapture: true,
    })
  })

  it('reports missing capabilities on a native mobile host with only the vault plugin (Android MVP)', () => {
    stubNativeMobileHost(androidPlugins)
    expect(platformCapabilities()).toEqual({
      speechCapture: false,
      paperDrawing: false,
      lanSync: false,
      localInference: false,
      secureKeyStorage: false,
      quickCapture: false,
    })
  })

  it('offers quick capture only where the native capture outbox exists', () => {
    expect(quickCaptureAvailable()).toBe(false)
    stubNativeMobileHost(iosPlugins)
    expect(quickCaptureAvailable()).toBe(true)
    vi.unstubAllGlobals()
    stubNativeMobileHost(androidPlugins)
    expect(quickCaptureAvailable()).toBe(false)
  })

  it('exposes the capability report on both policies', () => {
    stubNativeMobileHost(androidPlugins)
    const uiPolicy = platformUiPolicy('ipad')
    expect(uiPolicy.capabilities.speechCapture).toBe(false)
    expect(uiPolicy.capabilities.lanSync).toBe(false)
    // The tablet layout itself is unaffected — only plugin-backed affordances degrade.
    expect(uiPolicy.isIPad).toBe(true)
    expect(platformRuntimePolicy().capabilities.localInference).toBe(false)
  })
})

describe('lanSyncBackgroundDriver (APP-3 named capability)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lets the desktop LAN helper drive background sync where the host can configure it', () => {
    const desktopBridge = { lanSyncConfigure: async () => ({ ok: true as const }) }
    expect(lanSyncBackgroundDriver(desktopBridge)).toBe('desktop-helper')
    expect(lanSyncHelperDrivesBackgroundSync(desktopBridge)).toBe(true)
  })

  it('lets the per-process iOS runtime drive it on a native mobile host with the LAN plugin', () => {
    stubNativeMobileHost(iosPlugins)
    expect(lanSyncBackgroundDriver({})).toBe('mobile-runtime')
    expect(lanSyncHelperDrivesBackgroundSync({})).toBe(false)
  })

  it('has no driver where the host has no LAN sync (browser preview, Android MVP)', () => {
    expect(lanSyncBackgroundDriver({})).toBe('none')
    expect(lanSyncBackgroundDriver(null)).toBe('none')
    expect(lanSyncHelperDrivesBackgroundSync(null)).toBe(false)
    stubNativeMobileHost(androidPlugins)
    expect(lanSyncBackgroundDriver({})).toBe('none')
  })

  it('is part of the runtime policy', () => {
    expect(platformRuntimePolicy().lanSyncBackgroundDriver).toBe('none')
  })
})

describe('desktopHostBridge (APP-3)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('returns the Electron bridge on the desktop build and null on mobile or without a bridge', () => {
    expect(desktopHostBridge()).toBeNull()
    const bridge = { readFile: async () => '' }
    vi.stubGlobal('poutine', bridge)
    expect(desktopHostBridge()).toBe(bridge)
    vi.stubGlobal('__PLATFORM__', 'mobile')
    expect(desktopHostBridge()).toBeNull()
  })
})
