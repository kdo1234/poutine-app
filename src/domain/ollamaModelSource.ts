/**
 * Where an Ollama model downloads from (item 9.2c): directly from Ollama's own
 * registry (POST /api/pull), or from Hugging Face (the catalog's pinned GGUF files
 * from the Hugging Face source: huggingface.co or a mirror such as an Artifactory
 * huggingfaceml remote). One device-wide choice plus a per-model override, kept in
 * device-local app settings under `ollamaModelSource`. Main reads the same setting
 * when it installs (electron/components/ollamaModels.ts), so an install always
 * follows the effective choice and never falls back to the other way.
 */
import { formatModelBytes, type OnDeviceModelEntry } from './onDeviceModels'
import { registerSettingParser } from './settings/settingRegistries'

export const ollamaModelSources = ['ollama', 'huggingface'] as const
export type OllamaModelSource = typeof ollamaModelSources[number]

export type OllamaModelSourceChoice = {
  /** Every model without an override. */
  default: OllamaModelSource
  /** Per Ollama tag. */
  overrides: Record<string, OllamaModelSource>
}

const ollamaModelSourceSettingsKey = 'ollamaModelSource'

export const ollamaModelSourceLabels: Readonly<Record<OllamaModelSource, string>> = {
  ollama: 'Ollama',
  huggingface: 'Hugging Face',
}

function isSource(value: unknown): value is OllamaModelSource {
  return (ollamaModelSources as readonly unknown[]).includes(value)
}

/** The saved choice; anything missing or malformed is Ollama with no overrides. */
export function ollamaModelSourceFromSettings(settings: Record<string, unknown> | null | undefined): OllamaModelSourceChoice {
  const raw = settings?.[ollamaModelSourceSettingsKey] as { default?: unknown; overrides?: unknown } | undefined
  const overrides: Record<string, OllamaModelSource> = {}
  if (raw?.overrides && typeof raw.overrides === 'object' && !Array.isArray(raw.overrides)) {
    for (const [tag, source] of Object.entries(raw.overrides as Record<string, unknown>)) if (isSource(source)) overrides[tag] = source
  }
  return { default: isSource(raw?.default) ? raw.default : 'ollama', overrides }
}

export function effectiveOllamaModelSource(choice: OllamaModelSourceChoice, tag: string): OllamaModelSource {
  return choice.overrides[tag] ?? choice.default
}

/** Sets (a source) or clears ('default') one model's override. */
export function withOllamaModelOverride(choice: OllamaModelSourceChoice, tag: string, source: OllamaModelSource | 'default'): OllamaModelSourceChoice {
  const overrides = { ...choice.overrides }
  if (source === 'default') delete overrides[tag]
  else overrides[tag] = source
  return { ...choice, overrides }
}

/** The settings patch that stores `choice`. */
export function ollamaModelSourcePatch(choice: OllamaModelSourceChoice): Record<string, unknown> {
  return { [ollamaModelSourceSettingsKey]: { default: choice.default, overrides: choice.overrides } }
}

/** The Hugging Face source as Settings shows it: huggingface.co, or the mirror set in sources.json. */
function huggingFaceSourceText(source: { url: string; custom: boolean } | null): string {
  if (!source) return 'Hugging Face'
  return source.custom ? `your mirror ${source.url}` : new URL(source.url).host
}

/** Under the "Download models from" control: what the device-wide choice does. */
export function ollamaModelSourceSummary(source: OllamaModelSource, huggingFace: { url: string; custom: boolean } | null): string {
  return source === 'ollama'
    ? 'Ollama downloads each model from its own registry.'
    : `Poutine downloads each model's GGUF files from ${huggingFaceSourceText(huggingFace)}, checks every checksum, and hands them to Ollama.`
}

/** The Settings -> Components "Ollama models" row's source: Ollama's own registry, or the Hugging Face host whose GGUFs Poutine imports. */
export function ollamaModelsRowSource(source: OllamaModelSource, huggingFace: { url: string; custom: boolean } | null): string {
  if (source === 'ollama') return "Ollama's registry"
  return `${huggingFace ? new URL(huggingFace.url).host : 'Hugging Face'} (imported into Ollama)`
}

/** Under Download sources: Ollama has no source setting; its models follow the Hugging Face row only when set to download from Hugging Face. */
export function ollamaModelsSourcesLine(source: OllamaModelSource, huggingFace: { url: string; custom: boolean } | null): string {
  return `Ollama models: Ollama has no download-source setting of its own. They download from ${ollamaModelsRowSource(source, huggingFace)}; choose Ollama or Hugging Face per model in On-device models.`
}

/** Under a model row: where this model downloads from, and what. */
export function ollamaModelSourceLine(entry: OnDeviceModelEntry, source: OllamaModelSource, huggingFace: { url: string; custom: boolean } | null): string {
  if (source === 'ollama') return 'Downloads from Ollama'
  if (!entry.huggingFace) return 'Not available from Hugging Face'
  const bytes = entry.huggingFace.files.reduce((sum, file) => sum + file.size, 0)
  return `Downloads from ${huggingFaceSourceText(huggingFace)}: ${entry.huggingFace.repo}, ${formatModelBytes(bytes)}`
}

declare module './settings/settingTypes' {
  interface CustomSettingValues {
    ollamaModelSource: OllamaModelSourceChoice
  }
}

registerSettingParser('ollamaModelSource', (raw) => ollamaModelSourceFromSettings({ [ollamaModelSourceSettingsKey]: raw }))
