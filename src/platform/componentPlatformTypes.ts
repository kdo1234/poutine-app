import type { EnginePrepareProgress } from '../services/engines/engineTypes'
import type { DeviceClass } from '../domain/deviceClass'
import type { ComponentFailureCode, ComponentInstallState, ComponentKind, ComponentSourceEcosystem } from '../domain/componentInstallState'
import type { ComponentStatusReport } from '../domain/componentStatus'
import { formatModelBytes } from '../domain/onDeviceModels'

export type { ComponentSourceEcosystem }

/** A download of one model into this Mac's Ollama, run by the component owner in main (electron/components/ollamaModels.ts). */
export type OllamaModelPullRequest = { requestId: string; model: string; baseUrl: string }
export type OllamaModelPullReason = 'invalid-request' | 'already-running' | 'cancelled' | 'failed'
export type OllamaModelPullResult =
  | { ok: true }
  | { ok: false; reason: 'invalid-request' }
  | { ok: false; reason: 'already-running' }
  | { ok: false; reason: 'cancelled'; cancelled: true }
  | { ok: false; reason: 'failed' }
export type OllamaModelPullProgressEvent = { requestId: string; progress: EnginePrepareProgress }
/** The Hugging Face source a Hugging Face download of an Ollama model uses (custom: a mirror set in sources.json). */
export type OllamaModelHuggingFaceSource = { url: string; custom: boolean }

/**
 * A feature that needs owner-installed components: MLX chat with one catalog
 * model, one transcription backend, or the sandboxed agents' Python runtime. Main
 * resolves it to the runtimes, weight sets and external tools it needs
 * (electron/components/componentFeatures.ts); its Install… opens those rows in
 * Settings → Components.
 */
export type ComponentFeature = { kind: 'mlx-chat'; model: string } | { kind: 'transcript'; backend: string } | { kind: 'agent-runtime' }

export type ComponentFeatureStatus = {
  state: 'installed' | 'not-installed' | 'installing' | 'unsupported'
  /** Components still to download, by name. */
  missing: string[]
  /** Their Settings → Components row ids (what Install… opens). */
  missingIds: string[]
  /** Bytes still to download. */
  downloadBytes: number
  /** Tools the user installs themselves, with how. */
  externalMissing: Array<{ label: string; howToInstall: string }>
  progress?: { label: string; receivedBytes: number; totalBytes: number }
  error?: { code: string; message: string }
  unsupportedReason?: string
}

type ComponentRowActions = {
  install: boolean
  update: boolean
  remove: boolean
  cancel: boolean
  verify: boolean
  showInFinder: boolean
  checkAgain: boolean
}

/** The groups of Settings → Components: what Poutine installs, then what it only shows. */
export type ComponentGroup = 'runtimes' | 'weights' | 'external' | 'system'

/** One Settings → Components row (electron/components/componentsHost.ts). */
export type ComponentRow = {
  id: string
  group: ComponentGroup
  label: string
  purpose: string
  kind: ComponentKind
  state: ComponentInstallState
  installedVersion?: string
  pinnedVersion?: string
  /** Default / a mirror host / "Ollama's registry" / "Installed by you" / "macOS" / "Built in". */
  source: string
  downloadBytes?: number
  diskBytes?: number
  /** Where an external tool was found. */
  path?: string
  howToInstall?: string
  /** Waiting in the Install selected queue. */
  queued: boolean
  /** The last Verify on this row. */
  verified?: { ok: boolean; message: string }
  /** A Verify running now: bytes re-hashed of the bytes to hash (the Cancel action stops it). */
  verifying?: { checkedBytes: number; totalBytes: number }
  actions: ComponentRowActions
}

export type ComponentsPaneStatus = {
  rows: ComponentRow[]
  /** Free bytes on the volume holding the components folder, when known. */
  freeBytes?: number
  /** The install running now and what waits behind it. */
  queue: { running?: string; waiting: string[] }
  /** Main's part of the component status model (src/domain/componentStatus.ts): MLX and the LAN helper. */
  running: ComponentStatusReport
  /** ISO time main read it. */
  checkedAt: string
}

/** A source URL or sources.json the component owner refuses before it writes (CMP2). */
export type ComponentSourceRefusal = 'not-a-url' | 'https' | 'credentials' | 'not-an-object' | 'unknown-source' | 'invalid-json'

/** What a Components action answers when it does not run (R14). `low-disk` carries the byte counts the sentence names. */
export type ComponentsActionReason =
  | 'low-disk'
  | 'not-removable'
  | 'not-verifiable'
  | ComponentFailureCode
  | 'invalid-request'
  | 'nothing-installed'
  | 'save-failed'
  | ComponentSourceRefusal
  | 'huggingface-only'

export type ComponentsActionFailure = {
  ok: false
  reason: ComponentsActionReason
  neededBytes?: number
  freeBytes?: number
}

export type ComponentsActionResult = { ok: true } | ComponentsActionFailure

/** The failure object, one literal per reason. `low-disk` is the only reason with byte counts. */
export function componentsActionFailure(reason: 'low-disk', disk: { neededBytes: number; freeBytes: number }): ComponentsActionFailure
export function componentsActionFailure(reason: Exclude<ComponentsActionReason, 'low-disk'>): ComponentsActionFailure
export function componentsActionFailure(reason: ComponentsActionReason, disk?: { neededBytes: number; freeBytes: number }): ComponentsActionFailure {
  switch (reason) {
    case 'low-disk':
      return { ok: false, reason: 'low-disk', neededBytes: disk?.neededBytes ?? 0, freeBytes: disk?.freeBytes ?? 0 }
    case 'not-removable':
      return { ok: false, reason: 'not-removable' }
    case 'not-verifiable':
      return { ok: false, reason: 'not-verifiable' }
    case 'cancelled':
      return { ok: false, reason: 'cancelled' }
    case 'checksum':
      return { ok: false, reason: 'checksum' }
    case 'download':
      return { ok: false, reason: 'download' }
    case 'install':
      return { ok: false, reason: 'install' }
    case 'unsupported':
      return { ok: false, reason: 'unsupported' }
    case 'source':
      return { ok: false, reason: 'source' }
    case 'invalid-request':
      return { ok: false, reason: 'invalid-request' }
    case 'nothing-installed':
      return { ok: false, reason: 'nothing-installed' }
    case 'save-failed':
      return { ok: false, reason: 'save-failed' }
    case 'not-a-url':
      return { ok: false, reason: 'not-a-url' }
    case 'https':
      return { ok: false, reason: 'https' }
    case 'credentials':
      return { ok: false, reason: 'credentials' }
    case 'not-an-object':
      return { ok: false, reason: 'not-an-object' }
    case 'unknown-source':
      return { ok: false, reason: 'unknown-source' }
    case 'invalid-json':
      return { ok: false, reason: 'invalid-json' }
    case 'huggingface-only':
      return { ok: false, reason: 'huggingface-only' }
  }
}

/** The sentence a Components action shows for its reason. */
export function componentsActionMessage(failure: ComponentsActionFailure): string {
  switch (failure.reason) {
    case 'low-disk':
      return `Installing needs about ${formatModelBytes(failure.neededBytes ?? 0)} of free space; this device has ${formatModelBytes(failure.freeBytes ?? 0)}. Free some space or select fewer components.`
    case 'not-removable':
      return 'Only components Poutine installed can be removed.'
    case 'not-verifiable':
      return 'Only components Poutine installed can be verified.'
    case 'cancelled':
      return 'The install was cancelled.'
    case 'checksum':
      return "A downloaded file doesn't match its pinned checksum."
    case 'download':
      return 'The download failed.'
    case 'install':
      return 'The install failed.'
    case 'unsupported':
      return 'This component is not supported on this device.'
    case 'source':
      return 'The download source refused the install.'
    case 'invalid-request':
      return 'That request is not valid.'
    case 'nothing-installed':
      return 'Nothing is installed to show.'
    case 'save-failed':
      return 'The download source could not be saved.'
    case 'not-a-url':
      return 'That value is not a URL.'
    case 'https':
      return 'A download source must use https.'
    case 'credentials':
      return 'A download source URL must not carry credentials, a query or a fragment. Put a token in the token field.'
    case 'not-an-object':
      return 'sources.json must hold an object.'
    case 'unknown-source':
      return 'Unknown download source.'
    case 'invalid-json':
      return 'sources.json is not valid JSON; fix or delete it to use the default sources.'
    case 'huggingface-only':
      return 'Only the Hugging Face source can be set on this device.'
  }
}

/** Where a saved component-source token lives. Windows uses DPAPI, not the Mac Keychain. */
export function componentSourceTokenSavedText(origin: string | undefined, device: DeviceClass): string {
  const where = device === 'windows' ? 'for this device (DPAPI)' : device === 'linux' ? 'for this device' : 'in the Keychain'
  return `A token is saved ${where} for ${origin ?? 'this source'}; it is sent only there.`
}

/** An Ollama model pull's failure, one literal per reason. `cancelled` keeps the flag the renderer checks. */
export function ollamaPullFailure(reason: OllamaModelPullReason): Extract<OllamaModelPullResult, { ok: false }> {
  switch (reason) {
    case 'invalid-request':
      return { ok: false, reason: 'invalid-request' }
    case 'already-running':
      return { ok: false, reason: 'already-running' }
    case 'cancelled':
      return { ok: false, reason: 'cancelled', cancelled: true }
    case 'failed':
      return { ok: false, reason: 'failed' }
  }
}

/** The sentence a failed Ollama model pull shows. */
export function ollamaPullMessage(reason: OllamaModelPullReason): string {
  switch (reason) {
    case 'invalid-request':
      return 'That model download request is not valid.'
    case 'already-running':
      return 'That download is already running.'
    case 'cancelled':
      return 'The download was cancelled.'
    case 'failed':
      return 'The model download failed.'
  }
}

export type ComponentSourceRow = {
  ecosystem: ComponentSourceEcosystem
  label: string
  /** What uses it, in one line. */
  usedBy: string
  /** The public default. */
  defaultUrl: string
  /** The custom URL, or null on Default. */
  url: string | null
  /** A token is saved for this source, bound to `tokenOrigin`. Docker has none (Docker's own login). */
  token: { saved: boolean; origin?: string } | null
  /** What Test source downloads, e.g. "isexe 2.0.0 (3 KB)". */
  testArtifact: string
  /** What Test source checks of it; default "checks its checksum" (iOS pins no checksum). */
  testCheck?: string
}

export type ComponentSourcesStatus = {
  rows: ComponentSourceRow[]
  /** How the Ollama models row downloads (Ollama has no source setting of its own). */
  ollamaModels: string
  /** sources.json could not be read (it then fails closed). */
  error?: string
}

/** Save one source: url null = Default; token undefined = keep, '' = clear. */
export type ComponentSourceSaveRequest = {
  ecosystem: ComponentSourceEcosystem
  url: string | null
  token?: string
}

export type ComponentSourceTestResult = { ok: boolean; host: string; message: string }
