/**
 * Named desktop capabilities that main used to decide inline with `hostPlatform() === 'darwin'`
 * (PORT-1). Each takes the platform as an argument so a test can pin every platform's answer;
 * main passes `hostPlatform()`.
 */

import { generatedPlatformCapabilities, type PlatformCapabilityRow } from '../../src/domain/poutineRules'

/** This host's capability row. Darwin is mac, win32 is windows, linux is linux. A desktop with no row throws; another OS's row is never used. */
function hostRow(platform: NodeJS.Platform): PlatformCapabilityRow {
  if (platform === 'darwin') return generatedPlatformCapabilities('mac')
  if (platform === 'win32') return generatedPlatformCapabilities('windows')
  if (platform === 'linux') return generatedPlatformCapabilities('linux')
  throw new Error(`no capability row for ${platform}`)
}

/**
 * The Mac Share extension (a PlugIns appex, listed and enabled through pluginkit): the
 * `shareExtension` row of this host's capability file (mac for darwin, windows for win32).
 */
export function macShareExtensionSupported(platform: NodeJS.Platform): boolean {
  return hostRow(platform).shareExtension
}

/**
 * How a directly launched sandbox sidecar reaches the app. Windows has no inherited socket for it;
 * Linux keeps fd 3, so its sandbox has no network.
 */
export function sandboxDirectBridge(platform: NodeJS.Platform): 'fd' | 'tcp' {
  return platform === 'win32' ? 'tcp' : 'fd'
}

/** The capability row says whether this host restarts its Ollama app. */
export function ollamaAppRestartSupported(platform: NodeJS.Platform): boolean {
  return hostRow(platform).ollamaAppRestart
}

/**
 * Global "Send to Inbox" where the capability row allows it.
 */
export function sendToInboxShortcut(platform: NodeJS.Platform): boolean {
  if (platform !== 'darwin' && platform !== 'win32' && platform !== 'linux') return false
  return hostRow(platform).captureSelectionToInbox
}

/** Browsers whose extension install row this host shows. Safari only when that install exists. */
export function browserExtensionBrowsers(platform: NodeJS.Platform): Array<'chrome' | 'safari'> {
  const row = hostRow(platform)
  const browsers: Array<'chrome' | 'safari'> = []
  if (row.browserClip) browsers.push('chrome')
  if (row.safariExtensionInstall) browsers.push('safari')
  return browsers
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
  if (options.isTemporary) return true
  return hostRow(options.platform).shareFolderConsumption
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

/** This host's LAN sync helper (the conflict list and pairing). Off where the capability row says so. */
export function lanSyncSupported(platform: NodeJS.Platform): boolean {
  return hostRow(platform).lanSync
}
