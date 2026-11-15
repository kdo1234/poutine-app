import { isCodingAgentId } from './codingAgentHarness'
import { providerDisplayName } from './harnessRegistry'
import { isLanRemoteOllamaModel, modelOptionLabel } from './modelAvailability'
import { normalizedOllamaBaseUrl } from '../config/appConfig'
import type { ComponentStatus } from './componentStatus'
import type { ModelConfig } from './types'

/**
 * What the model picker lists (item 101): each model under its group, its readiness, and when it is not
 * ready the setup step that fixes it. The reasons come from the owners that already check
 * (`modelAvailabilityError`, `remoteModelReadinessError`, the component status model); this file only
 * groups and phrases them, so there is no second readiness rule.
 */

const modelPickerGroups = ['On this device', 'Not on this device', 'Ollama', 'API', 'Coding agents', 'Poutine Agent'] as const
export type ModelPickerGroup = typeof modelPickerGroups[number]

/** Ready on-device models are the only rows under "On this device". A model that cannot run is not in that group. */
export function modelPickerGroup(model: ModelConfig, ready = true): ModelPickerGroup {
  if (model.provider === 'mlx') return ready ? 'On this device' : 'Not on this device'
  if (model.provider === 'ollama') return 'Ollama'
  if (model.provider === 'agent') return 'Poutine Agent'
  return isCodingAgentId(model.provider) ? 'Coding agents' : 'API'
}

/** The setup step a not-ready row offers: a key to add, a component to install, or the Models settings. */
export type ModelSetupAction =
  | { kind: 'add-key'; label: 'Add key' }
  | { kind: 'install'; label: 'Install…'; rowIds: string[] }
  | { kind: 'open-models'; label: 'Open Settings → Models' }

// Both read the component status the Components pane shows (Ollama's reachability from the shell's inventory, merged by useModelReadiness; MLX's from main).
const componentOfProvider: Partial<Record<ModelConfig['provider'], { status: ComponentStatus['id']; rowId: string; name: string }>> = {
  mlx: { status: 'mlx', rowId: 'mlx-lm', name: 'MLX chat' },
  ollama: { status: 'ollama', rowId: 'ollama-app', name: 'Ollama' },
}

const componentInstallHint = 'Install it in Settings → Components.'

/** The reason a model whose component is not set up cannot run, or '' (the owners' own reasons take precedence). */
export function componentReadinessReason(model: ModelConfig, statuses: readonly ComponentStatus[]): string {
  const component = componentOfProvider[model.provider]
  if (!component || isLanRemoteOllamaModel(model)) return ''
  const running = statuses.find((candidate) => candidate.id === component.status)?.running
  if (running?.state === 'not-set-up') return `${component.name} is not set up. ${componentInstallHint}`
  return running?.state === 'unreachable' ? `${component.name} is unreachable.${running.reason ? ` ${running.reason}` : ''}` : ''
}

export function modelSetupAction(model: ModelConfig, reason: string): ModelSetupAction | null {
  if (!reason) return null
  const component = componentOfProvider[model.provider]
  if (component && reason.endsWith(componentInstallHint)) return { kind: 'install', label: 'Install…', rowIds: [component.rowId] }
  if (model.provider === 'anthropic' || model.provider === 'openai' || model.provider === 'azure' || model.provider === 'openaiCompatible') {
    return { kind: 'add-key', label: 'Add key' }
  }
  return { kind: 'open-models', label: 'Open Settings → Models' }
}

export type ModelPickerRow = {
  model: ModelConfig
  label: string
  group: ModelPickerGroup
  ready: boolean
  /** Why it cannot run, in the owner's words; '' when ready. */
  reason: string
  setup: ModelSetupAction | null
}

export type ModelPickerGroupRows = { group: ModelPickerGroup; rows: ModelPickerRow[] }

/**
 * The name a picker row and the composer pill show. The row's own marks (the dot, the greyed
 * setup step) carry readiness, so a local Ollama model is `Ollama · name` with no host and no
 * live status after it, and an on-device model is its display name without the `mlx.` prefix. A remote
 * Ollama host stays in the name: it tells two servers' same-named models apart.
 */
export function modelPickerLabel(model: ModelConfig, label: string): string {
  if (model.provider === 'mlx') return label.replace(`${providerDisplayName('mlx')} · `, '')
  if (model.provider === 'ollama' && !isLanRemoteOllamaModel(model)) {
    const hostAt = label.indexOf(` · ${normalizedOllamaBaseUrl(model.baseUrl)}`)
    return hostAt >= 0 ? label.slice(0, hostAt) : label
  }
  return label
}

export function modelPickerRow(
  model: ModelConfig,
  readinessReason: (model: ModelConfig) => string,
  optionLabel: (model: ModelConfig) => string = (item) => modelOptionLabel(item, []),
): ModelPickerRow {
  const reason = readinessReason(model)
  const ready = !reason
  return { model, label: modelPickerLabel(model, optionLabel(model)), group: modelPickerGroup(model, ready), ready, reason, setup: modelSetupAction(model, reason) }
}

/** The groups in the picker's order, empty ones left out, models keeping their given order inside a group. */
export function modelPickerGroupedRows(
  models: readonly ModelConfig[],
  readinessReason: (model: ModelConfig) => string,
  optionLabel?: (model: ModelConfig) => string,
): ModelPickerGroupRows[] {
  const rows = models.map((model) => modelPickerRow(model, readinessReason, optionLabel))
  return modelPickerGroups
    .map((group) => ({ group, rows: rows.filter((row) => row.group === group) }))
    .filter((entry) => entry.rows.length > 0)
}
