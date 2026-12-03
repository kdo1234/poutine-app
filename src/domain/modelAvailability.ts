import { normalizedOllamaBaseUrl } from '../config/appConfig'
import { shouldUseDesktopMlxBridge } from './mobileBuild'
import { isLoopbackHostname } from './loopbackUrl'
import { pairedOllamaDeviceId } from './pairedOllama'
import { mlxModelStateView } from './mlxModelState'
import { missingProviderKeyMessage } from './providerApiKeys'
import { codingAgentReadiness, isCodingAgentId, type CodingAgentHost } from './codingAgentHarness'
import { harnessRegistry, providerDisplayName } from './harnessRegistry'
import type { ModelConfig, ProviderKind } from './types'

/** `sizeOnDiskBytes` and `version` (the Hub commit) come from iOS for what is on disk. Lives here so the hook does not close a cycle. */
export type MlxModelEntry = { id: string; displayName: string; state: string; runtimeReady?: boolean; statusDetail?: string; sizeOnDiskBytes?: number; version?: string }

/** Where a model stands for a run (E5-3): the one shape Settings, the eval panel and the readiness checks read. */
export type ModelAvailability = {
  kind: 'remote' | 'checking' | 'unavailable' | 'unknown' | 'loaded' | 'installed' | 'missing'
  label: string
  detail: string
}
export type ModelAvailabilityResolver = (model: ModelConfig) => ModelAvailability

/** Mobile Settings copy when the native on-device list is empty. */
export const mlxUnavailableOnDeviceMessage = 'On-device MLX is not available on this device or simulator.'

export const mlxCatalogLoadingMessage = 'On-device models are still loading.'
export const mlxLmNotInstalledMessage = 'MLX chat is not installed on this device. Install it in Settings → Components.'

/**
 * Desktop catalog rows are not runnable until `mlx-lm` imports. The sandbox
 * proxy only sees model ids, so the probe result lives here as well as on the
 * entries the picker already passes through.
 */
let desktopMlxLmReady = false
let desktopMlxLmDetail = ''

export type MlxCatalogStatus = 'loading' | 'ready' | 'unavailable'

/** Mobile list: loading until `listModels` settles. Empty + unavailable matches Settings. */
let mlxListStatus: MlxCatalogStatus = 'loading'

const defaultOllamaAvailability: ModelAvailabilityResolver = () => ({ kind: 'installed', label: 'Installed', detail: '' })
let ollamaAvailabilityResolver: ModelAvailabilityResolver = defaultOllamaAvailability

export function noteDesktopMlxLmProbe(ready: boolean, detail = ''): void {
  desktopMlxLmReady = ready
  desktopMlxLmDetail = ready ? '' : detail
}

const mlxCatalogListeners = new Set<() => void>()

export function setMlxCatalogStatus(status: MlxCatalogStatus): void {
  if (mlxListStatus === status) return
  mlxListStatus = status
  for (const listener of [...mlxCatalogListeners]) listener()
}

/** External-store subscription for readers (`useSyncExternalStore(subscribeMlxCatalogStatus, mlxCatalogStatus)`). */
export function subscribeMlxCatalogStatus(listener: () => void): () => void {
  mlxCatalogListeners.add(listener)
  return () => { mlxCatalogListeners.delete(listener) }
}

export function mlxCatalogStatus(): MlxCatalogStatus {
  return mlxListStatus
}

/** The sandbox proxy asks the same Ollama check the chat uses, once inventory has published it. */
export function setSandboxOllamaAvailabilityResolver(resolver: ModelAvailabilityResolver | null): void {
  ollamaAvailabilityResolver = resolver ?? defaultOllamaAvailability
}

export function sandboxOllamaAvailability(model: ModelConfig): ModelAvailability {
  return ollamaAvailabilityResolver(model)
}

export function resetMlxAvailabilityForTests(): void {
  desktopMlxLmReady = false
  desktopMlxLmDetail = ''
  setMlxCatalogStatus('loading')
  ollamaAvailabilityResolver = defaultOllamaAvailability
}

function desktopMlxRuntimeMissing(entry: MlxModelEntry): boolean {
  if (!shouldUseDesktopMlxBridge()) return false
  return entry.runtimeReady !== true && !desktopMlxLmReady
}

function desktopMlxRuntimeError(): string {
  return desktopMlxLmDetail || mlxLmNotInstalledMessage
}

/**
 * An Ollama model a PAIRED Mac shares with this iPhone/iPad over the encrypted LAN relay
 * (src/domain/pairedOllama.ts) — the only Ollama a mobile build may use.
 */
export function isPairedMacOllamaModel(model: ModelConfig): boolean {
  return model.provider === 'ollama' && pairedOllamaDeviceId(model.baseUrl) !== null
}

/**
 * An Ollama model served from another machine (a paired Mac's, or a non-loopback base
 * URL). Local availability/inventory and memory checks don't apply.
 */
export function isLanRemoteOllamaModel(model: ModelConfig): boolean {
  if (model.provider !== 'ollama' || !model.baseUrl) return false
  if (isPairedMacOllamaModel(model)) return true
  try {
    return !isLoopbackHostname(new URL(model.baseUrl).hostname)
  } catch {
    // best-effort: a base URL that does not parse is not a remote model
    return false
  }
}

/** The model's short name: a `vendor/name` id shows only `name`. */
export function modelShortName(model: ModelConfig): string {
  return model.model.includes('/') ? model.model.split('/').pop() || model.model : model.model
}

/** `provider · short name`: the usage label under the sidebar's model line. */
export function modelUsageLabel(model: ModelConfig): string {
  return `${providerDisplayName(model.provider)} · ${modelShortName(model)}`
}

/**
 * The model's name for the picker. With a resolver it ends in the live Ollama status; without
 * one it is the settled name, the one a transcript line may carry (the status changes later).
 */
export function modelOptionLabel(
  model: ModelConfig,
  mlxModels: readonly MlxModelEntry[],
  ollamaModelAvailability?: ModelAvailabilityResolver,
): string {
  if (model.provider === 'mlx') {
    const entry = mlxModels.find((m) => m.id === model.model)
    return `${providerDisplayName('mlx')} · ${entry ? entry.displayName : model.model}`
  }
  if (harnessRegistry[model.provider].staticModel) return harnessRegistry[model.provider].shortLabel ?? harnessRegistry[model.provider].label
  const base = `${providerDisplayName(model.provider)} · ${model.model}`
  if (model.provider === 'ollama') {
    if (isPairedMacOllamaModel(model)) return `${base} (Mac)`
    const withHost = `${base} · ${normalizedOllamaBaseUrl(model.baseUrl)}`
    if (isLanRemoteOllamaModel(model) || !ollamaModelAvailability) return withHost
    return `${withHost} · ${ollamaModelAvailability(model).label}`
  }
  return base
}

/**
 * The selected model runs on a paired Mac that no longer shares it (asleep, off the
 * network, Ollama or sharing stopped): say so and offer an on-device model.
 */
function pairedMacUnreachableError(model: ModelConfig, mlxModels: readonly MlxModelEntry[]): string {
  const reason = `The Mac that runs "${model.model}" isn't reachable right now (it may be asleep, off this network, or it stopped sharing Ollama).`
  const ready = mlxModels.find((entry) => mlxModelStateView(entry.state).state === 'loaded')
    ?? mlxModels.find((entry) => mlxModelStateView(entry.state).state === 'installed')
  if (ready) return `${reason} Switch to the on-device model "${ready.displayName}" in the model picker to keep working.`
  return `${reason} Download an on-device model in Settings → Models to keep working without the Mac.`
}

/** What a remote model needs from this device, read by the caller. */
export type RemoteModelReadinessInput = {
  /** Which providers have a key saved (presence only); a provider absent from it is unknown. */
  providerKeys: Partial<Record<ProviderKind, boolean>>
  /** False where the coding-agent bridge (Claude Code, Copilot, Codex) does not exist, e.g. on iOS. */
  codingAgentsAvailable: boolean
  /**
   * Host for the picker preflight. Omitted: Mac when the bridge exists, otherwise other.
   * The renderer does not sniff the host OS (APP-3). The runs layer is the host gate
   * until the desktop shell reports Windows (R10b).
   */
  codingAgentHost?: CodingAgentHost
  /** False when a caller already knows the pinned CLI is missing. Omitted means present. */
  codingAgentInstalled?: boolean
  /** False when a caller already knows the agent is signed out. Omitted means unknown. */
  codingAgentSignedIn?: boolean | null
  /** Claude Code only. Omitted means the sandbox opener is treated as present. */
  codingAgentSandboxReady?: boolean
}

/**
 * Why a send to a remote model cannot start, as the setup step to take, or '' when it can: a hosted
 * provider whose API key is not saved, or a coding agent this device cannot run. A key whose
 * presence is unknown does not block (the request reports its own error).
 */
export function remoteModelReadinessError(model: ModelConfig, input: RemoteModelReadinessInput): string {
  if (model.provider === 'agent') {
    return input.codingAgentsAvailable
      ? ''
      : 'Poutine Agent (Python) is not available on this device. Pick another model in the model picker.'
  }
  if (isCodingAgentId(model.provider)) {
    const host = input.codingAgentHost ?? (input.codingAgentsAvailable ? 'mac' : 'other')
    const readiness = codingAgentReadiness(model.provider, {
      host,
      installed: input.codingAgentInstalled ?? true,
      signedIn: input.codingAgentSignedIn ?? null,
      sandboxReady: input.codingAgentSandboxReady ?? true,
    })
    if (readiness.state === 'ready') return ''
    return `${readiness.message} Pick another model in the model picker.`
  }
  return input.providerKeys[model.provider] === false ? missingProviderKeyMessage(model.provider) ?? '' : ''
}

export function modelAvailabilityError(
  model: ModelConfig,
  mlxModels: readonly MlxModelEntry[],
  ollamaModelAvailability: ModelAvailabilityResolver,
  /** Mobile only: models the paired Macs currently advertise (useRemoteOllamaModels). */
  pairedMacModels?: readonly ModelConfig[],
  /** Overrides the list status the mobile hook publishes. Omitted uses that status. */
  mlxCatalogStatusOverride?: MlxCatalogStatus,
): string {
  if (model.provider === 'mlx') {
    if (mlxModels.length === 0) {
      const status = mlxCatalogStatusOverride ?? mlxListStatus
      return status === 'loading' ? mlxCatalogLoadingMessage : mlxUnavailableOnDeviceMessage
    }
    const entry = mlxModels.find((m) => m.id === model.model)
    if (!entry) {
      return `MLX model "${model.model}" is not in the catalog. Select a different model in Settings.`
    }
    if (desktopMlxRuntimeMissing(entry)) return desktopMlxRuntimeError()
    if (shouldUseDesktopMlxBridge()) return ''
    const state = mlxModelStateView(entry.state)
    if (state.state === 'notInstalled') {
      return `"${entry.displayName}" is not downloaded yet. Download it in Settings → On-Device Models.`
    }
    if (state.state === 'downloading') {
      return `"${entry.displayName}" is still downloading. Please wait.`
    }
    if (state.state === 'loading') {
      return `"${entry.displayName}" is loading into memory. Please wait.`
    }
    if (state.state === 'error') {
      return `"${entry.displayName}" failed to load. Try deleting and re-downloading in Settings → On-Device Models.`
    }
    return ''
  }
  if (model.provider !== 'ollama') return ''
  // Remote (paired-Mac) Ollama models aren't in the local inventory; requests
  // report their own connection errors. On mobile, a model its Mac no longer
  // shares gets a clear message instead of a raw relay failure.
  if (isLanRemoteOllamaModel(model)) {
    if (!pairedMacModels || !isPairedMacOllamaModel(model)) return ''
    const advertised = pairedMacModels.some((entry) => entry.model === model.model && entry.baseUrl === model.baseUrl)
    return advertised ? '' : pairedMacUnreachableError(model, mlxModels)
  }
  const availability = ollamaModelAvailability(model)
  if (availability.kind === 'missing') return `Ollama model "${model.model}" is not installed. Install it with: ollama pull ${model.model}`
  if (availability.kind === 'unavailable') return `Ollama is unavailable for "${model.model}". ${availability.detail}`
  return ''
}
