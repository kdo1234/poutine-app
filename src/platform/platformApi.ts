/**
 * PlatformApi accessors. All service files import `platformApi` from this
 * module instead of reaching for `window.poutine` directly. At boot, main.tsx
 * calls `initPlatformApi` with the Electron bridge; for Capacitor a
 * CapacitorPlatformApi implementation will be passed instead.
 *
 * The `PlatformApi` interface itself lives in platformApiTypes.ts, which has no
 * runtime importers: an edit to the contract (a new IPC method) does not re-run
 * the ~425 tests that reach this module at runtime. Import the type from there
 * with `import type` (no re-export; .dependency-cruiser.cjs).
 */
import type { CorePlatformApi, PlatformApi, PlatformApiCapability, PlatformCapabilityApis } from './platformApiTypes'
import type { DeviceClass } from '../domain/deviceClass'
import { generatedPlatformCapabilities, type PlatformCapabilityRow } from '../domain/poutineRules'

let _platformApi: PlatformApi | null = null

/** Call once at app boot to register the platform implementation. */
export function initPlatformApi(api: PlatformApi) {
  _platformApi = api
}

/**
 * Returns the active platform API. Falls back to window.poutine when no
 * explicit init has been called (keeps tests that install window.poutine
 * directly working without modification). Returns null when unavailable.
 */
export function platformApi(): PlatformApi | null {
  const api = _platformApi ?? (typeof window !== 'undefined' ? (window.poutine ?? null) : null)
  if (!api || !_platformApiDecorator) return api
  let decorated = _decoratedPlatformApis.get(api)
  if (!decorated) {
    decorated = _platformApiDecorator(api)
    _decoratedPlatformApis.set(api, decorated)
  }
  return decorated
}

let _platformApiDecorator: ((api: PlatformApi) => PlatformApi) | null = null
let _decoratedPlatformApis = new WeakMap<PlatformApi, PlatformApi>()

/**
 * Debug-only: route every `platformApi()` caller through `decorate(api)` (the invariant
 * monitors' write-boundary observer, src/app/devInvariants.ts); null removes it.
 */
export function setPlatformApiDecorator(decorate: ((api: PlatformApi) => PlatformApi) | null) {
  _platformApiDecorator = decorate
  _decoratedPlatformApis = new WeakMap()
}

let readDeviceClass: () => DeviceClass = () => 'mac'

/** App boot registers getDeviceClass. Until then a desktop host is mac, which matches getDeviceClass off mobile. */
export function setPlatformDeviceClassReader(reader: () => DeviceClass) {
  readDeviceClass = reader
}

/** The device class registered at boot, or mac until `src/app/deviceClass.ts` registers. */
export function currentDeviceClass() {
  return readDeviceClass()
}

function capabilityRow() {
  return generatedPlatformCapabilities(readDeviceClass())
}

type BoundMethod<T> = [T] extends [(...args: infer A) => infer R] ? ((...args: A) => R) | null : NonNullable<T> | null

const memberCapability: Partial<Record<keyof PlatformApi, keyof PlatformCapabilityRow>> = {
  "reportLockState": "secureKeyStorage",
  "browserExtensionStatus": "browserClip",
  "browserClipPairingCode": "browserClip",
  "onCloudDeletionQuestion": "sync",
  "answerCloudDeletionQuestion": "sync",
  "dismissCloudDeletionQuestion": "sync",
  "onVaultCommitted": "sync",
  "shareText": "shareExtension",
  "securityPosture": "fileVault",
  "openFileVaultSettings": "fileVault",
  "providerRequestStart": "secureKeyStorage",
  "providerRequestAbort": "secureKeyStorage",
  "onProviderEvent": "secureKeyStorage",
  "providerKeyStatus": "secureKeyStorage",
  "setProviderKey": "secureKeyStorage",
  "deleteProviderKey": "secureKeyStorage",
  "testProviderKey": "secureKeyStorage",
  "reinstallProviderKeys": "secureKeyStorage",
  "remoteSyncTokenStatus": "secureKeyStorage",
  "setRemoteSyncToken": "secureKeyStorage",
  "deleteRemoteSyncToken": "secureKeyStorage",
  "peopleDirectoryTokenStatus": "secureKeyStorage",
  "setPeopleDirectoryToken": "secureKeyStorage",
  "deletePeopleDirectoryToken": "secureKeyStorage",
  "peopleDirectoryLookup": "secureKeyStorage",
  "trackerCredentialStatus": "secureKeyStorage",
  "setTrackerCredential": "secureKeyStorage",
  "deleteTrackerCredential": "secureKeyStorage",
  "trackerRequest": "secureKeyStorage",
  "speechHelper": "speechEngines",
  "recognizePage": "recognizeImageText",
  "correctDocumentImage": "localInference",
  "setListeningKeepAwake": "speechCapture",
  "appleFoundationModels": "appleFoundationModels",
  "transcribeAudio": "speechEngines",
  "failedTranscriptions": "speechEngines",
  "retryTranscription": "speechEngines",
  "discardFailedTranscription": "speechEngines",
  "startAudioTranscriptionRecording": "speechCapture",
  "stopAudioTranscriptionRecording": "speechCapture",
  "onSpeechAudioLevel": "speechCapture",
  "startSpeechRecognition": "speechCapture",
  "stopSpeechRecognition": "speechCapture",
  "onSpeechRecognitionResult": "speechCapture",
  "onSpeechRecognitionError": "speechCapture",
  "speechEngineAvailability": "speechEngines",
  "prepareSpeechEngine": "speechEngines",
  "pendingSpeechJournal": "speechCapture",
  "acknowledgeSpeechJournal": "speechCapture",
  "onSpeechRecordingState": "speechCapture",
  "listBluetoothPairedDevices": "lanSync",
  "clearBluetoothPairedDevices": "lanSync",
  "getBluetoothDeviceInfo": "lanSync",
  "getBluetoothDevicePublicKey": "lanSync",
  "lanSyncCommand": "lanSync",
  "scanPairingCode": "lanSync",
  // Also Remote Sync's: it gives main the window's open vault, which commands that name no vault mean.
  "lanSyncConfigure": "sync",
  "lanSyncMountRepo": "lanSync",
  "lanSyncUnmountRepo": "lanSync",
  "lanSyncForgetRepo": "lanSync",
  "onLanSyncEvent": "lanSync",
  "codingAgentStart": "codingAgentSandbox",
  "codingAgentAbort": "codingAgentSandbox",
  "codingAgentListModels": "codingAgentSandbox",
  "onCodingAgentEvent": "codingAgentSandbox",
  "onCodingAgentTool": "codingAgentSandbox",
  "codingAgentToolResult": "codingAgentSandbox",
  "onCodingAgentApproveWrite": "codingAgentSandbox",
  "onCodingAgentApproveWriteCancel": "codingAgentSandbox",
  "codingAgentApproveWriteResult": "codingAgentSandbox",
  "setRunMcpServers": "codingAgentSandbox",
  "runMcpServerCredentials": "codingAgentSandbox",
  "saveRunMcpServerHeader": "codingAgentSandbox",
  "signInRunMcpServer": "codingAgentSandbox",
  "forgetRunMcpServerCredentials": "codingAgentSandbox",
  "codingAgentSignInStatus": "codingAgentSandbox",
  "codingAgentSignIn": "codingAgentSandbox",
  "codingAgentSignInCode": "codingAgentSandbox",
  "codingAgentCancelSignIn": "codingAgentSandbox",
  "codingAgentSaveSignInToken": "codingAgentSandbox",
  "codingAgentSignOut": "codingAgentSandbox",
  "agentStart": "codingAgentSandbox",
  "agentAbort": "codingAgentSandbox",
  "onAgentEvent": "codingAgentSandbox",
  "onAgentBridgeRequest": "codingAgentSandbox",
  "agentBridgeRespond": "codingAgentSandbox",
  "agentClaimPaths": "codingAgentSandbox",
  "agentFinishRun": "codingAgentSandbox",
  "agentRunLog": "codingAgentSandbox",
  "onAgentRunLogged": "codingAgentSandbox",
  "agentRevertRun": "codingAgentSandbox",
  "onAgentBridgeCancel": "codingAgentSandbox",
  "lanBackgroundSyncStatus": "lanSync",
  "lanBackgroundSyncSettingsStatus": "lanSync",
  "setLanStayAwakeOnPower": "lanSync",
  "setLanOpenAtLogin": "setLanOpenAtLogin",
  "importApnsKey": "lanSync",
  "removeApnsKey": "lanSync",
  "testApnsPush": "lanSync",
  "checkSleepProxy": "sleepProxy",
  "onLanBackgroundSyncStatus": "lanSync",
  "homeArrivalState": "lanSync",
  "setHomeArrivalEnabled": "lanSync",
  "setHomeToCurrentLocation": "lanSync",
  "pairedOllamaRequest": "lanSync",
  "cancelPairedOllamaRequest": "lanSync",
  "agentRuntimeStatus": "codingAgentSandbox",
  "localModelRequestStart": "localInference",
  "localModelRequestAbort": "localInference",
  "onLocalModelEvent": "localInference",
  "ollamaModelPull": "localInference",
  "ollamaModelPullCancel": "localInference",
  "onOllamaModelPullProgress": "localInference",
  "ollamaModelHuggingFaceSource": "localInference",
  "componentFeatureStatus": "localInference",
  "componentsPaneStatus": "localInference",
  "componentsInstall": "localInference",
  "componentsCancel": "localInference",
  "componentsCancelAll": "localInference",
  "componentsRemove": "localInference",
  "componentsVerify": "localInference",
  "componentsCheckAgain": "localInference",
  "componentsShowInFinder": "localInference",
  "onComponentsChanged": "localInference",
  "componentSourcesStatus": "localInference",
  "componentSourceSave": "localInference",
  "componentSourceTest": "localInference",
  "browserClip": "browserClip",
  "onBrowserReclipped": "safariMailClipping",
  "listSyncConflicts": "sync",
  "resolveHeldSyncDeletion": "sync",
  "resolveUnrelatedSyncHistory": "sync",
  "resolveSyncConflict": "sync",
  "resolveSyncConflictGroup": "sync",
  "promoteSyncConflictCopy": "sync",
  "discardSyncConflictCopy": "sync",
  "onSyncConflictEvent": "sync",
  "systemMemoryBytes": "localInference",
  "dragObjectFile": "dragOut",
  "exportNote": "noteExport",
  "checkBiometricAvailability": "touchId",
  "authenticateWithBiometrics": "touchId",
  "openBrowserExtensionInstaller": "browserClip",
  "openBrowserExtensionTarget": "browserClip",
  "macShareExtensionStatus": "shareExtension",
  "openMacShareExtensionInstaller": "shareExtension",
  "openMacShareExtensionTarget": "shareExtension",
  "captureSelectionToInbox": "captureSelectionToInbox",
  "acknowledgeShare": "shareExtension",
  "restartOllama": "localInference",
  "mlx": "mlx"
}

function capabilityEnabled(name: keyof PlatformCapabilityRow, row: PlatformCapabilityRow) {
  if (name === 'codingAgentSandbox') return row.codingAgentSandbox !== 'none'
  return row[name] === true
}

/** Core methods, or null before the host bridge exists. */
export function corePlatformApi(): CorePlatformApi | null {
  return platformApi()
}

/**
 * The capability group when this host's YAML row enables it, otherwise null.
 * A missing capability is null — callers do not optional-call the method.
 */
export function platformCapability<K extends PlatformApiCapability>(name: K): PlatformCapabilityApis[K] | null {
  if (!capabilityEnabled(name, capabilityRow())) return null
  const api = platformApi()
  if (!api) return null
  return api as PlatformCapabilityApis[K]
}

/**
 * A method the YAML row may turn off, or that this host may omit.
 * Null when the capability is off or the method is absent. Does not call it.
 */
export function platformMethod<K extends keyof PlatformApi>(name: K): BoundMethod<PlatformApi[K]> {
  const cap = memberCapability[name]
  if (cap && !capabilityEnabled(cap, capabilityRow())) return null as BoundMethod<PlatformApi[K]>
  const api = platformApi()
  if (!api) return null as BoundMethod<PlatformApi[K]>
  const value = api[name]
  if (typeof value === 'function') return value.bind(api) as BoundMethod<PlatformApi[K]>
  return (value ?? null) as BoundMethod<PlatformApi[K]>
}
