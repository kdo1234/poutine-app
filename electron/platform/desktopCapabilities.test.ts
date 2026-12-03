import { describe, expect, it } from 'vitest'
import { generatedPlatformCapabilities } from '../../src/domain/poutineRules'
import {
  macShareConsumptionEnabled,
  dockOpenEventsSupported,
  activationPolicySupported,
  claudeSandboxSupported,
  chromeExtensionsOpensThroughMacApp,
  chromeLoadUnpackedStep,
  browserExtensionBrowsers,
  macShareExtensionSupported,
  ollamaAppRestartSupported,
  registersProtocolClientAtLaunch,
  safariExtensionInstallSupported,
  sendToInboxShortcut,
} from './desktopCapabilities'

const macOnly = { macShareExtensionSupported, safariExtensionInstallSupported, chromeExtensionsOpensThroughMacApp }

describe('desktop capabilities (PORT-1)', () => {
  for (const [name, capability] of Object.entries(macOnly)) {
    it(`${name} is true on darwin only`, () => {
      expect(capability('darwin')).toBe(true)
      expect(capability('win32')).toBe(false)
      expect(capability('linux')).toBe(false)
    })
  }

  it('the share extension answer is the shareExtension row of platform-capabilities.yaml', () => {
    expect(macShareExtensionSupported('darwin')).toBe(generatedPlatformCapabilities('mac').shareExtension)
    expect(macShareExtensionSupported('win32')).toBe(generatedPlatformCapabilities('windows').shareExtension)
  })

  it('Send to Inbox follows the capability row and stays off where there is no row', () => {
    expect(sendToInboxShortcut('darwin')).toBe(true)
    expect(sendToInboxShortcut('win32')).toBe(generatedPlatformCapabilities('windows').captureSelectionToInbox)
    expect(sendToInboxShortcut('linux')).toBe(true)
  })

  it('lists Chrome on Windows and Linux and adds Safari only where that install exists', () => {
    expect(browserExtensionBrowsers('win32')).toEqual(['chrome'])
    expect(browserExtensionBrowsers('linux')).toEqual(['chrome'])
    expect(browserExtensionBrowsers('darwin')).toEqual(['chrome', 'safari'])
  })

  it('the Chrome step names the Finder shortcut on the Mac only', () => {
    expect(chromeLoadUnpackedStep('darwin')).toBe(
      'Click Load unpacked, then paste/select the copied poutine-clipper folder path. On Mac, press ⇧⌘G in Finder to open the path directly. Do not select the browser-extension parent folder.',
    )
    expect(chromeLoadUnpackedStep('win32')).toBe(
      'Click Load unpacked, then paste/select the copied poutine-clipper folder path. Do not select the browser-extension parent folder.',
    )
    expect(chromeLoadUnpackedStep('linux')).toBe(chromeLoadUnpackedStep('win32'))
  })

  it('the protocol client registers on the Mac, Windows, and Linux for a real profile only', () => {
    expect(registersProtocolClientAtLaunch({ platform: 'darwin', isTemporary: false })).toBe(true)
    expect(registersProtocolClientAtLaunch({ platform: 'darwin', isTemporary: true })).toBe(false)
    expect(registersProtocolClientAtLaunch({ platform: 'win32', isTemporary: false })).toBe(true)
    expect(registersProtocolClientAtLaunch({ platform: 'win32', isTemporary: true })).toBe(false)
    expect(registersProtocolClientAtLaunch({ platform: 'linux', isTemporary: false })).toBe(true)
    expect(registersProtocolClientAtLaunch({ platform: 'linux', isTemporary: true })).toBe(false)
  })

  it('share consumption runs on the Mac, and in a temporary profile anywhere', () => {
    expect(macShareConsumptionEnabled({ platform: 'darwin', isTemporary: false })).toBe(true)
    expect(macShareConsumptionEnabled({ platform: 'win32', isTemporary: false })).toBe(false)
    expect(macShareConsumptionEnabled({ platform: 'linux', isTemporary: false })).toBe(false)
    expect(macShareConsumptionEnabled({ platform: 'linux', isTemporary: true })).toBe(true)
  })

  it.each([
    ['dockOpenEventsSupported', dockOpenEventsSupported],
    ['activationPolicySupported', activationPolicySupported],
    ['claudeSandboxSupported', claudeSandboxSupported],
  ])('%s is true on darwin only', (_name, capability) => {
    expect(capability('darwin')).toBe(true)
    expect(capability('win32')).toBe(false)
    expect(capability('linux')).toBe(false)
  })

  // The answers main gave before the rows existed (`hostPlatform() === 'darwin'`): the table pins each to its row.
  const darwinBefore = (platform: NodeJS.Platform) => platform === 'darwin'
  const rowOf = (platform: NodeJS.Platform) => generatedPlatformCapabilities(platform === 'darwin' ? 'mac' : 'windows')
  const table: Array<[string, (platform: NodeJS.Platform) => boolean, (platform: NodeJS.Platform) => boolean]> = [
    ['shareExtension', macShareExtensionSupported, (p) => rowOf(p).shareExtension],
    ['ollamaAppRestart', ollamaAppRestartSupported, (p) => rowOf(p).ollamaAppRestart],
    ['safariExtensionInstall', safariExtensionInstallSupported, (p) => rowOf(p).safariExtensionInstall],
    ['chromeOpensThroughMacApp', chromeExtensionsOpensThroughMacApp, (p) => rowOf(p).chromeOpensThroughMacApp],
    ['dockOpenEvents', dockOpenEventsSupported, (p) => rowOf(p).dockOpenEvents],
    ['activationPolicy', activationPolicySupported, (p) => rowOf(p).activationPolicy],
    ['codingAgentSandbox', claudeSandboxSupported, (p) => rowOf(p).codingAgentSandbox === 'seatbelt'],
    ['finderPathShortcut', (p) => chromeLoadUnpackedStep(p).includes('Finder'), (p) => rowOf(p).finderPathShortcut],
    ['protocolClientRegistration', (p) => registersProtocolClientAtLaunch({ platform: p, isTemporary: false }), (p) => rowOf(p).protocolClientRegistration],
    ['shareFolderConsumption', (p) => macShareConsumptionEnabled({ platform: p, isTemporary: false }), (p) => rowOf(p).shareFolderConsumption],
  ]
  for (const [row, capability, fromRow] of table) {
    it(`${row} equals its platform-capabilities.yaml row and what macOS did before`, () => {
      for (const platform of ['darwin', 'win32'] as const) {
        expect(capability(platform)).toBe(fromRow(platform))
        if (row !== 'protocolClientRegistration' && row !== 'ollamaAppRestart') expect(capability(platform)).toBe(darwinBefore(platform))
      }
      if (row === 'ollamaAppRestart' || row === 'protocolClientRegistration') expect(capability('linux')).toBe(true)
      else expect(capability('linux')).toBe(false)
    })
  }
})
