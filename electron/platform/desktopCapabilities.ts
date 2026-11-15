/**
 * Named desktop capabilities that main used to decide inline with `hostPlatform() === 'darwin'`
 * (PORT-1). Each takes the platform as an argument so a test can pin every platform's answer;
 * main passes `hostPlatform()`. Windows support is not shipped: the other-platform answer is the
 * one main already gave off the Mac.
 */

import { generatedPlatformCapabilities, type PlatformCapabilityRow } from '../../src/domain/poutineRules'

/** This host's row of platform-capabilities.yaml: mac for darwin, windows for any other desktop host. */
function hostRow(platform: NodeJS.Platform): PlatformCapabilityRow {
  return generatedPlatformCapabilities(platform === 'darwin' ? 'mac' : 'windows')
}

/**
 * The Mac Share extension (a PlugIns appex, listed and enabled through pluginkit): the
 * `shareExtension` row of platform-capabilities.yaml for this host's row (mac for darwin,
 * windows for any other desktop host).
 */
export function macShareExtensionSupported(platform: NodeJS.Platform): boolean {
  return hostRow(platform).shareExtension
}

/** Restarting the Ollama Mac app (osascript quit, open -a, brew services) is macOS-only. */
export function ollamaAppRestartSupported(platform: NodeJS.Platform): boolean {
  return hostRow(platform).ollamaAppRestart
}

/** Building and opening the Safari web extension needs macOS (Safari and Xcode). */
export function safariExtensionInstallSupported(platform: NodeJS.Platform): boolean {
  return hostRow(platform).safariExtensionInstall
}

/** The Chrome install instruction for the "Load unpacked" dialog; the Mac adds the Finder path shortcut. */
export function chromeLoadUnpackedStep(platform: NodeJS.Platform): string {
  const base = 'Click Load unpacked, then paste/select the copied poutine-clipper folder path.'
  const finderHint = hostRow(platform).finderPathShortcut ? ' On Mac, press ⇧⌘G in Finder to open the path directly.' : ''
  return `${base}${finderHint} Do not select the browser-extension parent folder.`
}

/** Chrome's extensions page opens through `open -a Google Chrome` (then Chromium) on macOS; elsewhere the default opener. */
export function chromeExtensionsOpensThroughMacApp(platform: NodeJS.Platform): boolean {
  return hostRow(platform).chromeOpensThroughMacApp
}

/** Whether launch registers Poutine as the `poutine://` client: macOS only, and never for a temporary profile. */
export function registersProtocolClientAtLaunch(options: { platform: NodeJS.Platform; isTemporary: boolean }): boolean {
  return hostRow(options.platform).protocolClientRegistration && !options.isTemporary
}

/** Share-folder consumption runs on the Mac, and in a temporary profile so a test run can drive it. */
export function macShareConsumptionEnabled(options: { platform: NodeJS.Platform; isTemporary: boolean }): boolean {
  return hostRow(options.platform).shareFolderConsumption || options.isTemporary
}

/** Dock open-url, open-file and drop events exist only on macOS. */
export function dockOpenEventsSupported(platform: NodeJS.Platform): boolean {
  return hostRow(platform).dockOpenEvents
}

/** The macOS activation policy (regular or accessory app) exists only on macOS. */
export function activationPolicySupported(platform: NodeJS.Platform): boolean {
  return hostRow(platform).activationPolicy
}

/** Claude Code runs only inside the macOS sandbox helper. */
export function claudeSandboxSupported(platform: NodeJS.Platform): boolean {
  return hostRow(platform).codingAgentSandbox === 'seatbelt'
}
