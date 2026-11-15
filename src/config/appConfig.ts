import type { ModelConfig, ProviderKind, TranscriptBackend, TranscriptLanguage } from '../domain/types'
import { harnessStaticModels, isProviderKind } from '../domain/harnessRegistry'
import catalog from './onDeviceModelCatalog.json' with { type: 'json' }
import { normalizeBaseUrl } from '../domain/baseUrl'

// Default endpoints. Dependency-free so the renderer services
// (aiCore, aiProviders), the eval harness and Electron main share
// one value instead of restating the literal.
export const defaultOllamaBaseUrl = 'http://localhost:11434'

/** The effective Ollama base URL: the default when unset, without trailing slashes. */
export function normalizedOllamaBaseUrl(baseUrl?: string) {
  return normalizeBaseUrl(baseUrl, defaultOllamaBaseUrl)
}

// The model catalog (onDeviceModelCatalog.json) is the one place a model id is written:
// its roles are the curated defaults, its remote rows the curated API models. A role or a
// remote default the JSON lacks fails at load, never as a silent empty id.
function catalogValue(value: string | undefined, what: string): string {
  if (!value) throw new Error(`onDeviceModelCatalog.json has no ${what}`)
  return value
}

/** The curated default per role: macFallback (unknown Mac memory), mobileDefault (iPhone), evalJudge, embedding. */
export const catalogModelRoles: Readonly<Record<'macFallback' | 'mobileDefault' | 'evalJudge' | 'embedding', string>> = {
  macFallback: catalogValue(catalog.roles.macFallback, 'roles.macFallback'),
  mobileDefault: catalogValue(catalog.roles.mobileDefault, 'roles.mobileDefault'),
  evalJudge: catalogValue(catalog.roles.evalJudge, 'roles.evalJudge'),
  embedding: catalogValue(catalog.roles.embedding, 'roles.embedding'),
}

/** The curated remote API models, in catalog order. */
export const catalogRemoteModels: ModelConfig[] = catalog.remote.map((entry) => {
  if (!isProviderKind(entry.provider)) throw new Error(`onDeviceModelCatalog.json remote row has an unknown provider: ${entry.provider}`)
  return 'baseUrl' in entry && entry.baseUrl
    ? { provider: entry.provider, model: entry.model, baseUrl: entry.baseUrl }
    : { provider: entry.provider, model: entry.model }
})

/** A remote provider's curated default, or undefined when the catalog curates no list for it (an Azure deployment is the user's own). */
export function catalogRemoteDefault(provider: ProviderKind): ModelConfig | undefined {
  const index = catalog.remote.findIndex((entry) => entry.provider === provider && 'default' in entry && entry.default === true)
  return index >= 0 ? catalogRemoteModels[index] : undefined
}

/** The remote rows the picker lists: the curated API models, then the harnesses that are their own model. */
export const remotePickerModels: ModelConfig[] = [...catalogRemoteModels, ...harnessStaticModels()]

export const defaultAnthropicModel = catalogValue(catalogRemoteDefault('anthropic')?.model, 'remote anthropic default')

// The MLX chat models, in catalog order. MobileModelCatalog.bundledModels in Swift has the same
// ids in the same order (src/config/mobileModelCatalogParity.test.ts enforces it). On iOS these
// run via on-device MLX; on macOS chat/eval route them through the bundled mlx_lm.server bridge.
export const mlxModelCatalog: Array<{ id: string; displayName: string }> = catalog.models
  .filter((entry) => entry.kind === 'llm' && entry.runtime === 'mlx-swift')
  .map((entry) => ({ id: entry.id, displayName: entry.id.split('/').pop() || entry.id }))

// iPhone default — see MobileModelCatalog.defaultModelId for why Qwen3.5 2B.
export const defaultMobileMlxModelId = catalogModelRoles.mobileDefault

/**
 * The catalog's Ollama chat models, best tier first: gemma4:12b, the Mac default (E4,
 * Ollama 0.34.4: 0.982 on task extraction against qwen3.6:27b's 0.949, ~60x faster).
 */
export const catalogOllamaChatModels: ModelConfig[] = catalog.models
  .filter((entry) => entry.kind === 'llm' && entry.runtime === 'ollama')
  .toSorted((a, b) => b.tier - a.tier)
  .map((entry) => ({ provider: 'ollama', model: entry.id }))

export const transcriptBackends: Array<{
  id: TranscriptBackend
  name: string
  description: string
  setup: string
}> = [
  {
    id: 'apple-speech',
    name: 'Apple Speech',
    description: 'Default. On-device Apple SpeechAnalyzer on Mac (macOS 26), iPhone, and iPad: live text while you speak, punctuated, audio never saved.',
    setup: 'Uses the microphone permission. macOS manages the language model download.',
  },
  {
    id: 'mlx-whisper',
    name: 'MLX Whisper for Apple Silicon (optional)',
    description: 'Optional engine using MLX and Hugging Face MLX Whisper models (more languages).',
    setup: 'Poutine installs mlx-whisper and the pinned mlx-community/whisper-large-v3-turbo weights (Apple silicon; Install… below). Needs ffmpeg: run `brew install ffmpeg`.',
  },
  {
    id: 'whisper-cpp',
    name: 'whisper.cpp local CPU',
    description: 'Local CPU fallback. Uses Homebrew whisper-cpp/whisper-cli with the ggml-base.en model stored under Poutine app data.',
    setup: 'Poutine downloads the pinned ggml-base.en model (Install… below). Needs whisper.cpp and ffmpeg: run `brew install whisper-cpp ffmpeg`.',
  },
  {
    id: 'distil-whisper',
    name: 'Distil-Whisper',
    description: 'Optional English model for recorded files and chunked microphone capture on this Mac. Live streaming stays on Apple Speech.',
    setup: 'On Apple silicon Poutine installs mlx-whisper and the pinned mlx-community/distil-whisper-large-v3 weights (1.51 GB); on other Macs it downloads the pinned ggml-distil-large-v3.bin for whisper.cpp (1.52 GB). Install… below. iPhone and iPad have no Whisper runtime, so they stay on Apple Speech.',
  },
  {
    id: 'canary',
    name: 'NVIDIA Canary',
    description: 'Optional multilingual model for recorded files and chunked microphone capture on this Mac. Live streaming stays on Apple Speech.',
    setup: 'Poutine installs mlx-audio and the pinned Mediform/canary-1b-v2-mlx-q8 weights (Q8 of nvidia/canary-1b-v2, CC-BY-4.0, 1.14 GB; Apple silicon). Install… below. iPhone and iPad have no Canary runtime, so they stay on Apple Speech.',
  },
  {
    id: 'granite-speech',
    name: 'IBM Granite Speech',
    description: 'Optional model for recorded files and chunked microphone capture on this Mac. Live streaming stays on Apple Speech.',
    setup: 'Poutine installs mlx-audio and the pinned ibm-granite/granite-speech-4.1-2b-plus weights (Apache-2.0, 4.23 GB; Apple silicon). Install… below. A Mac with 8 GB of RAM cannot spare that much. iPhone and iPad have no Granite Speech runtime, so they stay on Apple Speech.',
  },
]

export const transcriptLanguages: Array<{ id: TranscriptLanguage; name: string }> = [
  { id: 'en', name: 'English' },
  { id: 'auto', name: 'Auto detect' },
]
