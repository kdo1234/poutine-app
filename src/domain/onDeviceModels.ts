/**
 * "On-device models" view model (reports/tech-stt-local-models.md §5.4): one
 * list for chat LLMs, embedding and speech models with size, RAM estimate,
 * licence, languages, install state, download/delete actions and a
 * "recommended for this device" mark. The catalog is data
 * (src/config/onDeviceModelCatalog.json) so refreshing models is a data edit.
 */
import rawCatalog from '../config/onDeviceModelCatalog.json' with { type: 'json' }
import { formatBytes } from './appLocale'
import { normalizedOllamaBaseUrl } from '../config/appConfig'
import { engineOverheadBytes } from './limits'
import { estimateLlmMemory, memoryFits, type EngineAvailability, type EngineMemoryEstimate } from './engineMemory'
import { mlxModelStateView } from './mlxModelState'
import type { ModelConfig } from './types'

export type OnDeviceModelKind = 'llm' | 'embedding' | 'speech'
/** ollama = this Mac's Ollama; mlx-swift = in-app MLX (iOS); system = OS-managed assets; external = set up outside Poutine. */
export type OnDeviceModelRuntime = 'ollama' | 'mlx-swift' | 'system' | 'external'
export type OnDevicePlatform = 'mac' | 'ios'

export type OnDeviceModelEntry = {
  id: string
  kind: OnDeviceModelKind
  runtime: OnDeviceModelRuntime
  /** SpeechEngineId / LlmEngineId that serves it. */
  engine: string
  label: string
  /** Approximate download size in bytes (≈ weights for quantized models). */
  sizeBytes?: number
  kvBytesPerToken?: number
  contextTokens?: number
  licence: string
  languages: string[]
  /** Quality rank within a kind; higher is better. */
  tier: number
  platformTier?: Partial<Record<OnDevicePlatform, number>>
  platforms: OnDevicePlatform[]
  managedBySystem?: boolean
  /** An Ollama tag's pinned GGUF import from Hugging Face: what a Hugging Face download of the tag installs (every Ollama tag has one). */
  huggingFace?: OllamaHuggingFaceImport
  /** An Ollama tag's pinned manifest digest (`sha256:<64 hex>`): the build this catalog verified. A tag pulled from Ollama's registry that has another digest is flagged (ollamaBuildChanged). */
  ollamaDigest?: string
  /** An embedding model's task prefixes (nomic-embed-text is trained with `search_document: ` / `search_query: `) and vector size (AI6). */
  embedding?: EmbeddingModelSpec
}

type EmbeddingModelSpec = { documentPrefix: string; queryPrefix: string; dimensions?: number; similarityFloor?: number }

/** model (one file or split parts) and projector (a vision projector) both go to /api/create `files`. */
export type OllamaImportFileRole = 'model' | 'projector'

/**
 * How the component owner imports an Ollama tag from Hugging Face
 * (electron/components/ollamaModels.ts; items 9.2b, 9.2c): the GGUF file(s) at Ollama's
 * quantisation on the chosen repo (the maker's own, else ggml-org, else unsloth,
 * bartowski or lmstudio-community; `why` says which and why) at a 40-hex revision with
 * each file's sha256 and size, plus the template, parameters, system prompt, licence,
 * renderer, parser and minimum Ollama version from the tag's own Ollama manifest, so
 * the import behaves like Ollama's. Written by scripts/sandbox-runtime-lock.mjs --ollama.
 */
export type OllamaHuggingFaceImport = {
  repo: string
  revision: string
  /** Why this uploader (and what differs from Ollama's own files). */
  why: string
  files: Array<{ name: string; sha256: string; size: number; role: OllamaImportFileRole }>
  quant?: string
  template?: string
  parameters?: Record<string, unknown>
  system?: string
  license?: string
  renderer?: string
  parser?: string
  requires?: string
}

const importTextFields = ['quant', 'template', 'system', 'license', 'renderer', 'parser', 'requires'] as const
const importFileRoles = new Set<OllamaImportFileRole>(['model', 'projector'])

const kinds = new Set<OnDeviceModelKind>(['llm', 'embedding', 'speech'])
const runtimes = new Set<OnDeviceModelRuntime>(['ollama', 'mlx-swift', 'system', 'external'])
const ollamaDigestPattern = /^sha256:[0-9a-f]{64}$/u
const platformNames = new Set<OnDevicePlatform>(['mac', 'ios'])

function optionalText(value: unknown, field: string, id: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`Model ${id}: ${field} must be text`)
  return value
}

function nonEmptyText(value: unknown, field: string, id: string): string {
  const text = optionalText(value, field, id)
  if (!text) throw new Error(`Model ${id}: ${field} must be non-empty text`)
  return text
}

function huggingFaceImport(value: unknown, id: string): OllamaHuggingFaceImport | undefined {
  if (value === undefined) return undefined
  const raw = value as Record<string, unknown> | null
  if (!raw || typeof raw !== 'object') throw new Error(`Model ${id}: huggingFace must be an object`)
  if (typeof raw.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/u.test(raw.repo)) throw new Error(`Model ${id}: huggingFace.repo must be owner/name`)
  if (typeof raw.revision !== 'string' || !/^[0-9a-f]{40}$/u.test(raw.revision)) throw new Error(`Model ${id}: huggingFace.revision must be a 40-hex commit`)
  if (!Array.isArray(raw.files) || raw.files.length === 0) throw new Error(`Model ${id}: huggingFace.files must list the GGUF files`)
  const files = raw.files.map((file: Record<string, unknown>) => {
    if (typeof file?.name !== 'string' || !file.name || typeof file.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(file.sha256)) {
      throw new Error(`Model ${id}: every huggingFace file needs a name and a sha256`)
    }
    if (!importFileRoles.has(file.role as OllamaImportFileRole)) throw new Error(`Model ${id}: huggingFace file role must be model or projector`)
    const size = optionalNumber(file.size, 'huggingFace file size', id)
    if (!size) throw new Error(`Model ${id}: every huggingFace file needs its size in bytes`)
    return { name: file.name, sha256: file.sha256, size, role: file.role as OllamaImportFileRole }
  })
  if (!files.some((file) => file.role === 'model')) throw new Error(`Model ${id}: huggingFace.files needs a model file`)
  const text = (field: string) => optionalText(raw[field], `huggingFace.${field}`, id)
  const parameters = raw.parameters
  if (parameters !== undefined && (!parameters || typeof parameters !== 'object' || Array.isArray(parameters))) throw new Error(`Model ${id}: huggingFace.parameters must be an object`)
  return {
    repo: raw.repo,
    revision: raw.revision,
    why: nonEmptyText(raw.why, 'huggingFace.why', id),
    files,
    ...Object.fromEntries(importTextFields.flatMap((field) => {
      const value = text(field)
      return value === undefined ? [] : [[field, value]]
    })),
    ...(parameters ? { parameters: parameters as Record<string, unknown> } : {}),
  }
}

function optionalNumber(value: unknown, field: string, id: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`Model ${id}: ${field} must be a non-negative number`)
  return value
}

export function validateOnDeviceModelCatalog(raw: unknown): OnDeviceModelEntry[] {
  const list = (raw as { models?: unknown } | null)?.models
  if (!Array.isArray(list)) throw new Error('Model catalog: models must be an array')
  const seen = new Set<string>()
  return list.map((item: Record<string, unknown>) => {
    const id = item?.id
    if (typeof id !== 'string' || !id) throw new Error('Model catalog: every model needs an id')
    if (seen.has(id)) throw new Error(`Model ${id}: duplicate id`)
    seen.add(id)
    if (!kinds.has(item.kind as OnDeviceModelKind)) throw new Error(`Model ${id}: unknown kind ${String(item.kind)}`)
    if (!runtimes.has(item.runtime as OnDeviceModelRuntime)) throw new Error(`Model ${id}: unknown runtime ${String(item.runtime)}`)
    const platforms = Array.isArray(item.platforms) ? item.platforms.filter((p): p is OnDevicePlatform => platformNames.has(p as OnDevicePlatform)) : []
    if (platforms.length === 0) throw new Error(`Model ${id}: platforms must list mac and/or ios`)
    if (item.runtime === 'ollama' && item.huggingFace === undefined) throw new Error(`Model ${id}: an Ollama tag needs its huggingFace import`)
    if (item.runtime === 'ollama' && !(typeof item.ollamaDigest === 'string' && ollamaDigestPattern.test(item.ollamaDigest))) {
      throw new Error(`Model ${id}: an Ollama tag needs its ollamaDigest (sha256:<64 hex>)`)
    }
    return {
      id,
      kind: item.kind as OnDeviceModelKind,
      runtime: item.runtime as OnDeviceModelRuntime,
      engine: typeof item.engine === 'string' ? item.engine : String(item.runtime),
      label: typeof item.label === 'string' && item.label ? item.label : id,
      sizeBytes: optionalNumber(item.sizeBytes, 'sizeBytes', id),
      kvBytesPerToken: optionalNumber(item.kvBytesPerToken, 'kvBytesPerToken', id),
      contextTokens: optionalNumber(item.contextTokens, 'contextTokens', id),
      licence: typeof item.licence === 'string' ? item.licence : 'Unknown',
      languages: Array.isArray(item.languages) ? item.languages.map(String) : [],
      tier: optionalNumber(item.tier, 'tier', id) ?? 0,
      ...(item.platformTier && typeof item.platformTier === 'object' ? { platformTier: item.platformTier } : {}),
      platforms,
      ...(item.managedBySystem === true ? { managedBySystem: true } : {}),
      ...(typeof item.ollamaDigest === 'string' ? { ollamaDigest: item.ollamaDigest } : {}),
      ...(item.huggingFace === undefined ? {} : { huggingFace: huggingFaceImport(item.huggingFace, id) }),
      ...(item.embedding === undefined ? {} : { embedding: embeddingModelSpec(item.embedding, id) }),
    }
  })
}

function embeddingModelSpec(raw: unknown, id: string): EmbeddingModelSpec {
  const spec = raw as Record<string, unknown> | null
  if (!spec || typeof spec !== 'object') throw new Error(`Model ${id}: embedding must be an object`)
  const text = (key: string) => {
    const value = spec[key] ?? ''
    if (typeof value !== 'string') throw new Error(`Model ${id}: embedding.${key} must be a string`)
    return value
  }
  const dimensions = optionalNumber(spec.dimensions, 'embedding.dimensions', id)
  const similarityFloor = optionalNumber(spec.similarityFloor, 'embedding.similarityFloor', id)
  return { documentPrefix: text('documentPrefix'), queryPrefix: text('queryPrefix'), ...(dimensions === undefined ? {} : { dimensions }), ...(similarityFloor === undefined ? {} : { similarityFloor }) }
}

let cachedCatalog: OnDeviceModelEntry[] | null = null

export function onDeviceModelCatalog(): OnDeviceModelEntry[] {
  cachedCatalog ??= validateOnDeviceModelCatalog(rawCatalog)
  return cachedCatalog
}

/** One task-extraction eval result (Settings → Models), with its disk and RAM sizes resolved. */
export type TaskEvalModelResult = {
  model: string
  diskBytes?: number
  ramBytes: number
  accuracy: number
  precision: number
  recall: number
  f1: number
  durationMs: number
  fieldAccuracy: { title: number; assignees: number; dueDate: number; urgent: number }
}

/**
 * The catalog's task eval results (C5: one place for sizes and scores). A catalog model's disk
 * size is its row's sizeBytes and its RAM the same estimate the On-device models list shows;
 * a model the catalog does not offer keeps the sizes measured with its result.
 */
export function taskEvalModelResults(catalog: readonly OnDeviceModelEntry[] = onDeviceModelCatalog()): TaskEvalModelResult[] {
  return rawCatalog.taskEval.map((result) => {
    const entry = catalog.find((candidate) => candidate.id === result.model)
    const diskBytes = entry?.sizeBytes ?? ('diskBytes' in result ? result.diskBytes : undefined)
    const ramBytes = (entry ? catalogMemoryEstimate(entry)?.totalBytes : undefined) ?? result.ramBytes
    return { ...result, ramBytes, ...(diskBytes === undefined ? {} : { diskBytes }) }
  })
}

function ollamaEntry(tag: string, catalog: readonly OnDeviceModelEntry[]): OnDeviceModelEntry | undefined {
  return catalog.find((entry) => entry.runtime === 'ollama' && entry.id === tag)
}

/** The pinned Hugging Face import of an Ollama tag, when the catalog has a reviewed one. */
export function ollamaHuggingFaceImport(tag: string, catalog: readonly OnDeviceModelEntry[] = onDeviceModelCatalog()): OllamaHuggingFaceImport | undefined {
  return ollamaEntry(tag, catalog)?.huggingFace
}

/** Bytes of the pinned Hugging Face files an Ollama tag installs on the Hugging Face route (weights plus projector). */
export function huggingFaceDownloadBytes(entry: Pick<OnDeviceModelEntry, 'huggingFace'>): number | undefined {
  return entry.huggingFace?.files.reduce((sum, file) => sum + file.size, 0)
}

/**
 * The entry as the chosen route installs it. The catalog's sizeBytes is Ollama's own build; the
 * Hugging Face GGUF can be larger (qwen3.6 Q4_K_M is ~2 GB more), so on that route the download
 * and RAM estimates use the pinned files' size. Other entries and the Ollama route are unchanged.
 */
export function entryForOllamaRoute(entry: OnDeviceModelEntry, route: 'ollama' | 'huggingface'): OnDeviceModelEntry {
  const bytes = route === 'huggingface' && entry.runtime === 'ollama' ? huggingFaceDownloadBytes(entry) : undefined
  return bytes === undefined || bytes === entry.sizeBytes ? entry : { ...entry, sizeBytes: bytes }
}

/** Resident RAM at the entry's context; null for OS-managed/unknown-size models. */
export function catalogMemoryEstimate(entry: OnDeviceModelEntry, contextTokens = entry.contextTokens ?? 0): EngineMemoryEstimate | null {
  if (entry.sizeBytes === undefined) return null
  if (entry.kind === 'llm') {
    return estimateLlmMemory({ weightsBytes: entry.sizeBytes, kvBytesPerToken: entry.kvBytesPerToken ?? 0, contextTokens })
  }
  return { weightsBytes: entry.sizeBytes, kvCacheBytes: 0, overheadBytes: engineOverheadBytes, totalBytes: entry.sizeBytes + engineOverheadBytes }
}

/** Share of a Mac's installed RAM a model may use; the rest stays for macOS and apps. */
const macModelMemoryShare = 0.55

export type DeviceMemory = {
  platform: OnDevicePlatform
  /** Installed RAM (Mac). */
  totalBytes?: number | null
  /** Memory this process may still allocate (iOS `os_proc_available_memory`). */
  availableBytes?: number | null
}

function modelMemoryBudgetBytes(memory: DeviceMemory): number | null {
  if (memory.platform === 'ios') return typeof memory.availableBytes === 'number' && memory.availableBytes > 0 ? memory.availableBytes : null
  return typeof memory.totalBytes === 'number' && memory.totalBytes > 0 ? memory.totalBytes * macModelMemoryShare : null
}

type OnDeviceModelStatus =
  | 'loaded'
  | 'installed'
  | 'notInstalled'
  | 'downloading'
  | 'error'
  | 'managedBySystem'
  | 'systemDownloadAvailable'
  | 'unsupported'
  | 'unavailable'
  | 'external'

export type OnDeviceModelRow = {
  entry: OnDeviceModelEntry
  status: OnDeviceModelStatus
  statusLabel: string
  /** 0…1 while downloading, null when indeterminate. */
  progress?: number | null
  /** Size of a pending OS-managed download, when the engine reports it. */
  downloadBytes?: number
  ramEstimateBytes: number | null
  /** null when the device's memory is unknown or the model has no size. */
  fits: boolean | null
  recommended: boolean
  /** Selected chat model / active embedding model. */
  inUse: boolean
  actions: { download: boolean; cancel: boolean; delete: boolean; systemDownload: boolean; use: boolean }
  /** An installed Ollama-registry model whose digest is not the catalog's pinned build, and the user has not chosen Keep for it. Re-pull or Keep is offered. */
  upstreamChanged?: boolean
}

export type OnDeviceModelRowsInput = {
  catalog: OnDeviceModelEntry[]
  memory: DeviceMemory
  ollama?: {
    /** The Ollama URL is this device (downloads/deletes allowed). */
    local: boolean
    /** Settings host for these rows. An omitted URL is the default Ollama host. */
    baseUrl?: string
    installed: string[]
    /** The installed models' manifest digests, by ollamaModelKey. */
    installedDigests?: Record<string, string>
    /** The digest the user chose Keep for, by ollamaModelKey: that build is no longer flagged. */
    keptDigests?: Record<string, string>
    loaded: string[]
    /** Set when this inventory was read from a different host than `baseUrl`. */
    checkedBaseUrl?: string
    /** Pulls in progress: model id → fraction (null = indeterminate). */
    pulling?: Record<string, number | null>
    failed?: Record<string, string>
  }
  mlx?: Array<{ id: string; state: string }>
  /** Availability reported by registered engines for OS-managed entries. */
  system?: Record<string, EngineAvailability>
  selected?: Pick<ModelConfig, 'provider' | 'model'> & { baseUrl?: string }
  embeddingModel?: string
  /** Where each Ollama tag downloads from; unset means Ollama. Sizes and fit follow the route. */
  ollamaRoute?: (tag: string) => 'ollama' | 'huggingface'
}

/**
 * How an embedding model's vectors are made and told apart (AI6): the task prefixes its catalog
 * entry names (none for a model the catalog does not know), and its identity, the model name with
 * the weights digest and vector size. The vector store keys vectors by the identity, so another
 * digest or dimension re-embeds, as another text does.
 */
export type EmbeddingModelProfile = { identity: string; documentPrefix: string; queryPrefix: string; /** The least cosine similarity a semantic hit needs (SQ5); 0 for a model the catalog does not know. */ similarityFloor: number }

/** The catalog's embedding entry for `model` (by its Ollama key), when the catalog knows it. */
export function catalogEmbeddingModel(model: string, catalog: readonly OnDeviceModelEntry[] = onDeviceModelCatalog()): OnDeviceModelEntry | undefined {
  const key = ollamaModelKey(model)
  return catalog.find((candidate) => candidate.kind === 'embedding' && ollamaModelKey(candidate.id) === key)
}

/**
 * The profile of `model`. A catalog model is keyed by the catalog's weights digest and
 * dimension. A model the catalog does not know is keyed by `installedDigest`, the digest its
 * Ollama server reports for it (`/api/tags`): its weights fix its vector size, so a new
 * digest covers a new dimension too. Without that digest it is keyed by its name alone.
 */
export function embeddingModelProfile(model: string, catalog: readonly OnDeviceModelEntry[] = onDeviceModelCatalog(), installedDigest?: string): EmbeddingModelProfile {
  const key = ollamaModelKey(model)
  const entry = catalogEmbeddingModel(model, catalog)
  if (!entry) {
    const digest = (installedDigest ?? '').trim().replace(/^sha256:/u, '')
    return { identity: digest ? `${key}@ollama:${digest.slice(0, 16)}` : key, documentPrefix: '', queryPrefix: '', similarityFloor: 0 }
  }
  const digest = entry.huggingFace?.files.find((file) => file.role === 'model')?.sha256 ?? ''
  const dimensions = entry.embedding?.dimensions
  const identity = [key, digest ? `@sha256:${digest.slice(0, 16)}` : '', dimensions ? `/${dimensions}` : ''].join('')
  return { identity, documentPrefix: entry.embedding?.documentPrefix ?? '', queryPrefix: entry.embedding?.queryPrefix ?? '', similarityFloor: entry.embedding?.similarityFloor ?? 0 }
}

export function ollamaModelKey(name: string): string {
  const trimmed = name.trim()
  return trimmed.endsWith(':latest') ? trimmed.slice(0, -':latest'.length) : trimmed
}

const noActions = { download: false, cancel: false, delete: false, systemDownload: false, use: false }

function percent(fraction: number | null | undefined) {
  return typeof fraction === 'number' ? ` ${Math.round(fraction * 100)}%` : ''
}

/**
 * True when the installed copy came from Ollama's registry (the Hugging Face route installs a build with another
 * manifest digest, pinned by its GGUF sha256 instead) and its digest is not the catalog's pin. The model is kept
 * and usable; the row offers Re-pull or Keep. Keep records the digest it was chosen for, so a later change flags again.
 */
function ollamaBuildChanged(entry: OnDeviceModelEntry, input: OnDeviceModelRowsInput): boolean {
  const key = ollamaModelKey(entry.id)
  const installed = input.ollama?.installedDigests?.[key]
  if (!entry.ollamaDigest || !installed || input.ollamaRoute?.(entry.id) === 'huggingface') return false
  const digest = installed.startsWith('sha256:') ? installed : `sha256:${installed}`
  return digest !== entry.ollamaDigest && input.ollama?.keptDigests?.[key] !== digest
}

type SpeechAvailabilityReason = 'unsupported' | 'unavailable'

/** The sentence a speech engine's closed availability reason shows. */
function speechAvailabilityLabel(reason: SpeechAvailabilityReason): string {
  switch (reason) {
    case 'unsupported':
      return 'Not supported on this device'
    case 'unavailable':
      return 'Unavailable right now'
  }
}

function rowState(entry: OnDeviceModelEntry, input: OnDeviceModelRowsInput): Pick<OnDeviceModelRow, 'status' | 'statusLabel' | 'progress' | 'actions' | 'downloadBytes' | 'upstreamChanged'> {
  if (entry.runtime === 'external') return { status: 'external', statusLabel: 'Set up outside Poutine', actions: noActions }
  if (entry.runtime === 'system') {
    const availability = input.system?.[entry.id]
    if (!availability) return { status: 'unavailable', statusLabel: 'Not available in this build', actions: noActions }
    switch (availability.state) {
      case 'ready': return { status: 'managedBySystem', statusLabel: 'Ready · managed by the system', actions: noActions }
      case 'needsDownload': return {
        status: 'systemDownloadAvailable',
        statusLabel: 'Managed by the system · download available',
        actions: { ...noActions, systemDownload: true },
        ...(availability.sizeBytes !== undefined ? { downloadBytes: availability.sizeBytes } : {}),
      }
      case 'downloading': return { status: 'downloading', statusLabel: 'Downloading (system)', progress: null, actions: noActions }
      case 'unsupported': return { status: 'unsupported', statusLabel: speechAvailabilityLabel('unsupported'), actions: noActions }
      case 'unavailable': return { status: 'unavailable', statusLabel: speechAvailabilityLabel('unavailable'), actions: noActions }
    }
  }
  if (entry.runtime === 'mlx-swift') {
    const mlx = input.mlx?.find((item) => item.id === entry.id)
    if (!mlx) return { status: 'unavailable', statusLabel: 'Not available on this device', actions: noActions }
    const view = mlxModelStateView(mlx.state)
    const status: OnDeviceModelStatus = view.state === 'loaded' || view.state === 'loading' ? 'loaded'
      : view.downloaded ? 'installed'
      : view.state === 'downloading' ? 'downloading'
      : view.state === 'error' ? 'error'
      : 'notInstalled'
    return {
      status,
      statusLabel: view.label,
      actions: { ...noActions, download: view.canDownload, cancel: view.canCancel, delete: view.canDelete, use: view.downloaded },
    }
  }
  // ollama
  const ollama = input.ollama
  const key = ollamaModelKey(entry.id)
  const local = Boolean(ollama?.local)
  const pulling = ollama?.pulling && key in ollama.pulling ? ollama.pulling[key] : undefined
  if (pulling !== undefined) {
    return { status: 'downloading', statusLabel: `Downloading${percent(pulling)}`, progress: pulling, actions: { ...noActions, cancel: local } }
  }
  const installed = (ollama?.installed ?? []).some((name) => ollamaModelKey(name) === key)
  const loaded = (ollama?.loaded ?? []).some((name) => ollamaModelKey(name) === key)
  const failed = ollama?.failed?.[key]
  if (loaded || installed) {
    const upstreamChanged = ollamaBuildChanged(entry, input)
    return {
      status: loaded ? 'loaded' : 'installed',
      statusLabel: upstreamChanged ? 'Upstream changed: not the verified build' : loaded ? 'Loaded' : 'Downloaded',
      ...(upstreamChanged ? { upstreamChanged } : {}),
      actions: { ...noActions, delete: local, use: entry.kind === 'llm' },
    }
  }
  if (failed) return { status: 'error', statusLabel: `Download failed: ${failed}`, actions: { ...noActions, download: local } }
  if (ollama?.checkedBaseUrl) {
    return {
      status: 'notInstalled',
      statusLabel: `Not checked on this host. Last inventory was ${ollama.checkedBaseUrl}.`,
      actions: { ...noActions, download: local },
    }
  }
  return { status: 'notInstalled', statusLabel: local ? 'Not downloaded' : 'Not on this Ollama', actions: { ...noActions, download: local } }
}

/** An omitted selected URL is this settings host. An explicit URL has to equal it. */
function selectedOllamaHost(selectedBaseUrl: string | undefined, settingsBaseUrl: string | undefined): string {
  return selectedBaseUrl?.trim() ? normalizedOllamaBaseUrl(selectedBaseUrl) : normalizedOllamaBaseUrl(settingsBaseUrl)
}

function isInUse(entry: OnDeviceModelEntry, input: OnDeviceModelRowsInput): boolean {
  if (entry.kind === 'embedding') return Boolean(input.embeddingModel) && ollamaModelKey(input.embeddingModel!) === ollamaModelKey(entry.id)
  if (entry.kind !== 'llm' || !input.selected) return false
  if (entry.runtime === 'ollama') {
    const settingsHost = normalizedOllamaBaseUrl(input.ollama?.baseUrl)
    return input.selected.provider === 'ollama'
      && ollamaModelKey(input.selected.model) === ollamaModelKey(entry.id)
      && selectedOllamaHost(input.selected.baseUrl, input.ollama?.baseUrl) === settingsHost
  }
  if (entry.runtime === 'mlx-swift') return input.selected.provider === 'mlx' && input.selected.model === entry.id
  return false
}

function entryTier(entry: OnDeviceModelEntry, platform: OnDevicePlatform) {
  return entry.platformTier?.[platform] ?? entry.tier
}

/**
 * Highest-tier catalog model of `runtime` whose weights + KV + overhead + margin
 * fit this device's budget. Ties go to the smaller download. Null when the
 * budget is unknown or nothing fits — callers keep a small fallback and must
 * not treat null as permission to load a larger model.
 */
export function bestFittingCatalogModel(memory: DeviceMemory, runtime: OnDeviceModelRuntime): OnDeviceModelEntry | null {
  const budget = modelMemoryBudgetBytes(memory)
  if (budget === null) return null
  const fitting = onDeviceModelCatalog().filter((entry) => {
    if (entry.kind !== 'llm' || entry.runtime !== runtime || !entry.platforms.includes(memory.platform)) return false
    const estimate = catalogMemoryEstimate(entry)
    return estimate !== null && memoryFits(estimate, budget)
  })
  fitting.sort((a, b) => entryTier(b, memory.platform) - entryTier(a, memory.platform)
    || (a.sizeBytes ?? 0) - (b.sizeBytes ?? 0))
  return fitting[0] ?? null
}

/**
 * True when the catalog says this id fits, false when it does not, null when
 * the id has no size or the device's memory is unknown. System and external
 * runtimes stay null: the OS or another process owns their memory.
 */
export function catalogModelFits(modelId: string, memory: DeviceMemory): boolean | null {
  const entry = onDeviceModelCatalog().find((candidate) => candidate.id === modelId)
  if (!entry || entry.runtime === 'system' || entry.runtime === 'external') return null
  const estimate = catalogMemoryEstimate(entry)
  const budget = modelMemoryBudgetBytes(memory)
  if (!estimate || budget === null) return null
  return memoryFits(estimate, budget)
}

/** Refuse a catalogued model the device's budget cannot hold. Unknown size or unknown memory does not throw. */
export function assertCatalogModelFits(modelId: string, memory: DeviceMemory): void {
  if (catalogModelFits(modelId, memory) === false) throw new Error(`This device does not have enough memory to load ${modelId}.`)
}

/**
 * Speech weights are checked even when another process loads them. System
 * assets with no size, and an unknown budget, stay null so the caller does
 * not invent a fit. Chat models keep using catalogModelFits.
 */
export function speechCatalogModelFits(modelId: string, memory: DeviceMemory): boolean | null {
  const entry = onDeviceModelCatalog().find((candidate) => candidate.id === modelId)
  if (!entry || entry.kind !== 'speech') return null
  const estimate = catalogMemoryEstimate(entry)
  const budget = modelMemoryBudgetBytes(memory)
  if (!estimate || budget === null) return null
  return memoryFits(estimate, budget)
}

/** Smallest download of a runtime, used only when nothing fits. */
export function smallestCatalogModelId(platform: OnDevicePlatform, runtime: OnDeviceModelRuntime): string | null {
  const candidates = onDeviceModelCatalog().filter((entry) => (
    entry.kind === 'llm' && entry.runtime === runtime && entry.platforms.includes(platform) && entry.sizeBytes !== undefined
  ))
  candidates.sort((a, b) => (a.sizeBytes ?? 0) - (b.sizeBytes ?? 0))
  return candidates[0]?.id ?? null
}

const unusableStatuses = new Set<OnDeviceModelStatus>(['unsupported', 'unavailable', 'external'])

export function onDeviceModelRows(input: OnDeviceModelRowsInput): OnDeviceModelRow[] {
  const platform = input.memory.platform
  const budget = modelMemoryBudgetBytes(input.memory)
  const rows: OnDeviceModelRow[] = input.catalog
    .filter((entry) => entry.platforms.includes(platform))
    .map((catalogEntry) => {
      const entry = input.ollamaRoute ? entryForOllamaRoute(catalogEntry, input.ollamaRoute(catalogEntry.id)) : catalogEntry
      const estimate = catalogMemoryEstimate(entry)
      const state = rowState(entry, input)
      const fits = estimate && budget !== null ? memoryFits(estimate, budget) : null
      const inUse = isInUse(entry, input)
      return {
        entry,
        ...state,
        ramEstimateBytes: estimate?.totalBytes ?? null,
        fits,
        recommended: false,
        inUse,
        actions: { ...state.actions, use: state.actions.use && !inUse },
      }
    })
  // Recommended = per kind, the highest tier that runs here and fits (system
  // assets with no size count as fitting); ties go to the smaller download.
  const kindsPresent = new Set(rows.map((row) => row.entry.kind))
  for (const kind of kindsPresent) {
    const candidates = rows.filter((row) => row.entry.kind === kind
      && !unusableStatuses.has(row.status)
      && (row.entry.runtime === 'system' ? true : row.fits === true))
    candidates.sort((a, b) => entryTier(b.entry, platform) - entryTier(a.entry, platform)
      || (a.entry.sizeBytes ?? 0) - (b.entry.sizeBytes ?? 0))
    if (candidates[0]) candidates[0].recommended = true
  }
  return rows
}

/** Decimal GB/MB, like Finder and Ollama report download sizes. */
/** FR52/FR54: the one delete confirmation for every runtime; a selected chat or active embedding model is named as in use. */
export function modelDeleteConfirmation(model: { label: string; sizeBytes?: number; inUse: boolean }) {
  const parts = [
    model.inUse ? `${model.label} is the model in use now; deleting it leaves you without a working model until you choose another.` : '',
    model.sizeBytes !== undefined ? `Frees about ${formatModelBytes(model.sizeBytes)}. You can download it again later.` : 'You can download it again later.',
  ].filter(Boolean)
  return { title: `Delete ${model.label}`, message: parts.join(' '), confirmTitle: 'Delete' }
}

export function formatModelBytes(bytes: number): string {
  return formatBytes(Math.max(bytes, 1e6))
}

/** Any size, small ones too (a source test's file): B, KB, then as formatModelBytes. */
export function formatByteSize(bytes: number): string {
  return formatBytes(bytes)
}

/** An on-disk model's Size and Version, as the Mac Components table shows them: "1.8 GB on disk · version ab12cd3"; empty when nothing is on disk. */
export function onDeviceModelFootprintLine(footprint: { sizeOnDiskBytes?: number; version?: string }): string {
  const parts: string[] = []
  if (footprint.sizeOnDiskBytes !== undefined) parts.push(`${formatByteSize(footprint.sizeOnDiskBytes)} on disk`)
  if (footprint.version) parts.push(`version ${footprint.version}`)
  return parts.join(' · ')
}

/** "≈5.0 GB download · ≈6.3 GB RAM · Apache-2.0 · Multilingual" */
export function onDeviceModelMetaLine(row: Pick<OnDeviceModelRow, 'entry' | 'ramEstimateBytes'>): string {
  const parts: string[] = []
  if (row.entry.sizeBytes !== undefined) parts.push(`≈${formatModelBytes(row.entry.sizeBytes)} download`)
  if (row.ramEstimateBytes !== null) parts.push(`≈${formatModelBytes(row.ramEstimateBytes)} RAM`)
  parts.push(row.entry.licence)
  const languages = row.entry.languages
  if (languages.length > 3) parts.push(`${languages.slice(0, 3).join(', ')} +${languages.length - 3}`)
  else if (languages.length > 0) parts.push(languages.map((language) => (language === 'multilingual' ? 'Multilingual' : language)).join(', '))
  return parts.join(' · ')
}

/** Licence text for the terms that are not an open-source licence, and the credit a CC-BY model owes. Keyed by the catalog's `licence` label. */
const licenceTextLinks: Record<string, string> = {
  'Gemma Terms of Use': 'https://ai.google.dev/gemma/terms',
  'Llama 3.2 Community License': 'https://www.llama.com/llama3_2/license/',
  'NVIDIA Open Model License': 'https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/',
  'CC-BY-4.0': 'https://creativecommons.org/licenses/by/4.0/',
}

/** The licence line's extras: a link to the licence text and, for CC-BY-4.0, the attribution line. Null when the model needs neither. */
export function onDeviceModelLicenceNote(entry: Pick<OnDeviceModelEntry, 'label' | 'licence'>): { url: string; attribution: string | null } | null {
  const url = licenceTextLinks[entry.licence]
  if (!url) return null
  const attribution = entry.licence === 'CC-BY-4.0' ? `${entry.label}: NVIDIA, licensed under CC-BY-4.0. Converted to MLX 8-bit; no other changes.` : null
  return { url, attribution }
}
