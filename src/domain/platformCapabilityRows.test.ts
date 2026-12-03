import { describe, expect, it } from 'vitest'
import { generatedPlatformCapabilities } from './poutineRules'
import { capabilityRow, composePlatformCapabilities } from './platformCapabilityRows'

describe('capability rows (APP-3)', () => {
  it('composes one row per OS file and throws when the running desktop has none', () => {
    const composed = composePlatformCapabilities({
      windows: 'supportsMultiplePanelGroups: true\ncodingAgentSandbox: none\n',
    })
    expect(capabilityRow(composed.platforms, 'windows')).toMatchObject({ supportsMultiplePanelGroups: true, codingAgentSandbox: 'none' })
    expect(() => capabilityRow(composed.platforms, 'linux')).toThrow(/no capability row for linux/)
    expect(composed.platforms.linux).toBeUndefined()
  })

  it('keeps the Mac, iPad, and iPhone rows and leaves the new Windows keys false', () => {
    expect(generatedPlatformCapabilities('mac')).toMatchObject({
      dragOut: true,
      noteExport: true,
      browserClip: true,
      captureSelectionToInbox: true,
      setLanOpenAtLogin: true,
      recognizeImageText: true,
      codingAgentSandbox: 'seatbelt',
    })
    expect(generatedPlatformCapabilities('ipad')).toMatchObject({
      supportsMultiplePanelGroups: true,
      canEditPaperInk: true,
      dragOut: false,
      noteExport: false,
      browserClip: true,
      captureSelectionToInbox: true,
      setLanOpenAtLogin: true,
      recognizeImageText: true,
    })
    expect(generatedPlatformCapabilities('iphone')).toMatchObject({
      supportsMultiplePanelGroups: false,
      dragOut: false,
      noteExport: false,
      browserClip: true,
    })
    expect(generatedPlatformCapabilities('windows').codingAgentSandbox).toBe('unsandboxed')
    expect(generatedPlatformCapabilities('linux').codingAgentSandbox).toBe('bubblewrap')
    expect(generatedPlatformCapabilities('linux')).toMatchObject({
      supportsMultiplePanelGroups: true,
      sync: true,
      localInference: true,
      ollamaAppRestart: true,
      captureSelectionToInbox: true,
      lanSync: false,
      shareExtension: false,
      mlx: false,
      appleFoundationModels: false,
      sleepProxy: false,
      safariMailClipping: false,
      quickCapture: false,
      canEditPaperInk: false,
      canRunRoutines: false,
      recognizeImageText: false,
    })
  })
})
