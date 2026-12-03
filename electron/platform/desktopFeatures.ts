/**
 * The one caller for each desktop feature (PORT-1). Darwin runs the Mac owner.
 * Windows runs the Windows owner. Linux runs the Linux owner. Anywhere else
 * the feature is not available.
 */
import { existsSync } from 'node:fs'
import { browserClipPortFor } from '../browserClipPort'
import { externalToolPaths, externalToolStatus, externalTools } from '../components/externalTools'
import { SecretStoreError, type SecretStore } from '../secretStore'
import { hostPlatform } from './host'
import { featureOwner } from './owner'
import { macComponents } from './darwin/components'
import { macFileIntake } from './darwin/fileIntake'
import { macRegisterProtocol, type ProtocolClientApp } from './darwin/protocol'
import { macLoginSwitch, macQuitsWhenLastWindowCloses, type LoginItemApp } from './darwin/resident'
import { macSecrets } from './darwin/secrets'
import { macSpeech } from './darwin/speech'
import { installMacTray, type ResidentTrayDeps } from './darwin/tray'
import { windowsComponents, windowsExternalToolStatus, windowsFoundToolPaths, windowsToolHint } from './win32/components'
import { windowsClipServerPort } from './win32/browserClip'
import { windowsFileIntake } from './win32/fileIntake'
import { createWindowsPresence, type WindowsPresence, type WindowsPresenceCommand } from './win32/presence'
import { windowsRegisterProtocol } from './win32/protocol'
import { windowsLoginSwitch, windowsQuitsWhenLastWindowCloses } from './win32/resident'
import { windowsSecrets } from './win32/secrets'
import { windowsAgentLaunchSpec } from './win32/agentLaunch'
import { windowsRestartOllama } from './win32/ollamaRestart'
import { windowsRemoteGit } from './win32/remoteGit'
import { windowsSpeech } from './win32/speech'
import { installWindowsTray } from './win32/tray'
import { linuxComponents, linuxExternalToolStatus, linuxFoundToolPaths, linuxToolHint } from './linux/components'
import { linuxClipServerPort } from './linux/browserClip'
import { linuxFileIntake } from './linux/fileIntake'
import { createLinuxPresence } from './linux/presence'
import { linuxRegisterProtocol } from './linux/protocol'
import { linuxLoginSwitch, linuxQuitsWhenLastWindowCloses } from './linux/resident'
import { linuxSecrets } from './linux/secrets'
import { linuxAgentLaunchSpec } from './linux/agentLaunch'
import { lanSyncSupported } from './desktopCapabilities'
import { linuxRestartOllama } from './linux/ollamaRestart'
import { linuxRemoteGit } from './linux/remoteGit'
import { linuxSpeech } from './linux/speech'
import { installLinuxTray } from './linux/tray'

export function secretStoreFor(platform: NodeJS.Platform = hostPlatform()) {
  return featureOwner(platform, { darwin: macSecrets, win32: windowsSecrets, linux: linuxSecrets })
}

/** A desktop with no secret owner cannot store a secret. */
function unavailableSecretStore(): SecretStore {
  const refuse = () => Promise.reject(new SecretStoreError('unavailable', 'Secure storage is not available on this system.'))
  return {
    has: () => Promise.resolve(false),
    get: () => Promise.resolve(null),
    set: refuse,
    delete: refuse,
    names: () => Promise.resolve([]),
  }
}

/** Darwin uses the Mac store. Windows uses the Windows store. Linux uses the Linux store. Anywhere else storage is not available. */
export function createDesktopSecretStore(platform: NodeJS.Platform, options: Parameters<typeof macSecrets.create>[0]) {
  const owner = secretStoreFor(platform)
  return owner ? owner.create(options) : unavailableSecretStore()
}

export function speechFeature(platform: NodeJS.Platform = hostPlatform()) {
  return featureOwner(platform, { darwin: macSpeech, win32: windowsSpeech, linux: linuxSpeech })
}

export function installResidentTray(platform: NodeJS.Platform, deps: ResidentTrayDeps): boolean {
  const install = featureOwner(platform, { darwin: installMacTray, win32: installWindowsTray, linux: installLinuxTray })
  return install ? install(deps) : false
}

export function registerPoutineProtocol(platform: NodeJS.Platform, app: ProtocolClientApp, options: { isTemporary: boolean }): boolean {
  const register = featureOwner(platform, { darwin: macRegisterProtocol, win32: windowsRegisterProtocol, linux: linuxRegisterProtocol })
  return register ? register(app, options) : false
}

export function fileIntakeFor(platform: NodeJS.Platform = hostPlatform()) {
  return featureOwner(platform, { darwin: macFileIntake, win32: windowsFileIntake, linux: linuxFileIntake })
}

export function quitsWhenLastWindowCloses(platform: NodeJS.Platform = hostPlatform()): boolean {
  const quits = featureOwner(platform, { darwin: macQuitsWhenLastWindowCloses, win32: windowsQuitsWhenLastWindowCloses, linux: linuxQuitsWhenLastWindowCloses })
  return quits ? quits() : true
}

export function loginSwitch(platform: NodeJS.Platform, app: LoginItemApp) {
  const owner = featureOwner(platform, { darwin: macLoginSwitch, win32: windowsLoginSwitch, linux: linuxLoginSwitch })
  return owner ? owner(app) : null
}

export function desktopRuntime(platform: NodeJS.Platform = hostPlatform()) {
  return featureOwner(platform, { darwin: macComponents, win32: windowsComponents, linux: linuxComponents })
}

export function componentEntriesFor(platform: NodeJS.Platform = hostPlatform()) {
  return desktopRuntime(platform)?.list() ?? []
}

type ToolExists = (path: string) => boolean
type ToolStatusDeps = { exists?: ToolExists; probe?: (file: string) => Promise<string | null> }
type ToolStatus = { id: string; path: string | null; version: string | null }

function macFoundToolPaths(id: string, exists: ToolExists): string[] {
  const tool = externalTools.find((item) => item.id === id)
  return tool ? externalToolPaths(tool.id, exists) : []
}

function macToolHint(id: string): string | undefined {
  return externalTools.find((tool) => tool.id === id)?.howToInstall
}

function windowsToolHintFor(id: string): string | undefined {
  return windowsToolHint(id) ?? undefined
}

function linuxToolHintFor(id: string): string | undefined {
  return linuxToolHint(id) ?? undefined
}

async function macExternalToolStatus(id: string, deps: ToolStatusDeps): Promise<ToolStatus | null> {
  const tool = externalTools.find((item) => item.id === id)
  return tool ? externalToolStatus(tool.id, deps) : null
}

/** Every existing path for a user-installed tool. Darwin uses the Mac list. Windows uses the Windows list. Linux uses the Linux list. */
export function desktopToolPaths(id: string, exists: ToolExists = existsSync, platform: NodeJS.Platform = hostPlatform()): string[] {
  const paths = featureOwner(platform, { darwin: macFoundToolPaths, win32: windowsFoundToolPaths, linux: linuxFoundToolPaths })
  return paths ? paths(id, exists) : []
}

/** The first existing path for a user-installed tool, or null. */
export function desktopToolPath(id: string, exists: (path: string) => boolean = existsSync, platform: NodeJS.Platform = hostPlatform()): string | null {
  return desktopToolPaths(id, exists, platform)[0] ?? null
}

/** The install sentence for a user-installed tool, when this desktop has one. */
export function desktopToolHint(id: string, platform: NodeJS.Platform = hostPlatform()): string | undefined {
  const hint = featureOwner(platform, { darwin: macToolHint, win32: windowsToolHintFor, linux: linuxToolHintFor })
  return hint ? hint(id) : undefined
}

/** Path and version for a pane row. Darwin probes the Mac list. Windows probes the Windows list. Linux probes the Linux list. */
export async function desktopExternalToolStatus(
  id: string,
  deps: ToolStatusDeps = {},
  platform: NodeJS.Platform = hostPlatform(),
): Promise<ToolStatus | null> {
  const status = featureOwner(platform, { darwin: macExternalToolStatus, win32: windowsExternalToolStatus, linux: linuxExternalToolStatus })
  return status ? status(id, deps) : null
}

/** Remote git through PoutineGitCore. Darwin keeps the Mac helper; these owners are not that helper. */
export function remoteGitFor(platform: NodeJS.Platform = hostPlatform()) {
  return featureOwner(platform, { win32: windowsRemoteGit, linux: linuxRemoteGit })
}

/** True where `PoutineGitRemote` reads and resolves the conflict inbox: a system with it and no LAN sync helper. */
export function conflictInboxUsesGitRemote(platform: NodeJS.Platform = hostPlatform()): boolean {
  return !lanSyncSupported(platform) && remoteGitFor(platform) !== null
}

/** Direct Python-agent launch. Darwin uses the Seatbelt helper instead. Linux wraps CPython in bubblewrap. */
export function agentLaunchFor(platform: NodeJS.Platform = hostPlatform()) {
  return featureOwner(platform, { win32: windowsAgentLaunchSpec, linux: linuxAgentLaunchSpec })
}

/** Restart the Ollama app. Darwin keeps the Mac quit-and-open path in main. */
export function ollamaRestartFor(platform: NodeJS.Platform = hostPlatform()) {
  return featureOwner(platform, { win32: windowsRestartOllama, linux: linuxRestartOllama })
}

/** The three Mach-O helpers exist only on the Mac. */
export function spawnsMachOHelpers(platform: NodeJS.Platform = hostPlatform()): boolean {
  const owner = featureOwner(platform, { darwin: () => true, win32: () => false, linux: () => false })
  return owner ? owner() : false
}

/**
 * The clip server port. Darwin uses the shared port rule. Windows and Linux use their clip owners.
 * A desktop with no owner serves none.
 */
export function clipServerPortFor(
  platform: NodeJS.Platform,
  options: { env: NodeJS.ProcessEnv; isTemporaryProfile: boolean },
): number | null {
  if (platform === 'darwin') return browserClipPortFor(options)
  const clip = featureOwner(platform, { win32: windowsClipServerPort, linux: linuxClipServerPort })
  return clip ? clip(options) : null
}

/** Windows Hello or Linux polkit, or null on a desktop that still uses its own check. */
export function userPresenceFor(platform: NodeJS.Platform, runCommand: WindowsPresenceCommand): WindowsPresence | null {
  const create = featureOwner(platform, { win32: createWindowsPresence, linux: createLinuxPresence })
  return create ? create({ runCommand }) : null
}
