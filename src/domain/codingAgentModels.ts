/**
 * Which model, and how much thinking, a coding agent runs with (chat's agent pill).
 *
 * The choice is the chat's own: its context's `agentRuns` (src/services/chatVault.ts), one entry
 * per agent, so a chat moved from Claude Code to Codex never sends a Claude alias to Codex. A
 * missing entry, or '' in it, is the agent's own default: the SDK picks the account's model and
 * the model's default effort. A queued prompt keeps the context it was queued with, choice included.
 *
 * The catalog: Claude Code's are its model aliases (`opus`, `sonnet`, `haiku`, `fable`), which the
 * CLI resolves to the account's current version; listing exact versions needs a live sandboxed
 * session. Codex lists its catalog with `codex debug models`, Copilot with `client.listModels()`
 * (electron/codingAgentModelCatalog.ts). Main checks a choice again before passing it to the SDK
 * (`codingAgentRunChoice`), so a renderer cannot put an arbitrary string into a CLI argument.
 */
import { codingAgentLabel, isCodingAgentId, type CodingAgentId } from './codingAgentHarness'

export type CodingAgentRunChoice = {
  /** The agent's model id, '' for the agent's default. */
  model: string
  /** The thinking level, '' for the model's default. */
  effort: string
}

/** A chat's choices, one per agent. An agent without an entry runs its defaults. */
export type CodingAgentRuns = Partial<Record<CodingAgentId, CodingAgentRunChoice>>

export type CodingAgentModelOption = {
  id: string
  label: string
  /** Thinking levels this model takes; empty when it takes none. */
  efforts: readonly string[]
  defaultEffort?: string
}

/** What the agent pill lists for one agent. */
export type CodingAgentModelCatalog = {
  models: readonly CodingAgentModelOption[]
  /** The levels offered while the model is the agent's default (the SDK passes them through). */
  defaultModelEfforts: readonly string[]
}

export type CodingAgentModelListResult =
  | { ok: true; models: CodingAgentModelOption[] }
  | { ok: false; reason: 'unknown-agent' | 'list-failed' }

/** The pill's line when an agent's CLI answered with no models (Copilot does for some accounts, e.g. a Free plan). */
export function codingAgentNoModelsNote(id: CodingAgentId): string {
  return `${codingAgentLabel(id)} offers no models for this account.`
}

/** The pill's line when an agent's CLI could not list its models (signed out, offline, a CLI error). */
export function codingAgentModelListFailure(id: CodingAgentId): string {
  return `${codingAgentLabel(id)} could not list its models. Default still works.`
}

const claudeEfforts = ['low', 'medium', 'high', 'xhigh', 'max'] as const
/** The SDKs' effort enums: an effort outside its agent's list is refused. */
const agentEfforts: Readonly<Record<CodingAgentId, readonly string[]>> = {
  'claude-code': claudeEfforts,
  copilot: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
}

const claudeCodeModels: readonly CodingAgentModelOption[] = [
  { id: 'opus', label: 'Opus', efforts: claudeEfforts },
  { id: 'sonnet', label: 'Sonnet', efforts: claudeEfforts },
  { id: 'haiku', label: 'Haiku', efforts: [] },
  { id: 'fable', label: 'Fable', efforts: claudeEfforts },
]

/** The catalog before (or without) a live listing: Claude's aliases; Codex and Copilot offer only the default. */
export function codingAgentStaticCatalog(id: CodingAgentId): CodingAgentModelCatalog {
  return {
    models: id === 'claude-code' ? claudeCodeModels : [],
    defaultModelEfforts: id === 'codex' ? ['low', 'medium', 'high', 'xhigh'] : ['low', 'medium', 'high'],
  }
}

/** The catalog with a live listing's models in place of the static ones. */
export function codingAgentCatalog(id: CodingAgentId, listed: readonly CodingAgentModelOption[] | null): CodingAgentModelCatalog {
  const base = codingAgentStaticCatalog(id)
  return listed && listed.length > 0 ? { ...base, models: listed } : base
}

const modelIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,79}$/

/** Whether `model` can be an agent's model id: a short token with no spaces, quotes or leading dash. */
function isCodingAgentModelId(model: string): boolean {
  return modelIdPattern.test(model)
}

/**
 * The choice main passes to the SDK. A model id that is not a plain token, or an effort the
 * agent's SDK does not name, is dropped (the agent's default), never forwarded.
 */
export function codingAgentRunChoice(id: CodingAgentId, raw: { model?: unknown; effort?: unknown } | null | undefined): CodingAgentRunChoice {
  const model = typeof raw?.model === 'string' ? raw.model.trim() : ''
  const effort = typeof raw?.effort === 'string' ? raw.effort.trim() : ''
  return {
    model: model && isCodingAgentModelId(model) ? model : '',
    effort: effort && agentEfforts[id].includes(effort) ? effort : '',
  }
}

const noChoice: CodingAgentRunChoice = { model: '', effort: '' }

/** One agent's choice in a chat ('' each when the chat has none for it). */
export function chatCodingAgentRun(runs: CodingAgentRuns | undefined, id: CodingAgentId): CodingAgentRunChoice {
  return runs?.[id] ?? noChoice
}

/** A chat context's `agentRuns`, checked: unknown agents, bad values and default-only entries are dropped. */
export function codingAgentRunsFrom(raw: unknown): CodingAgentRuns {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const runs: CodingAgentRuns = {}
  for (const [id, value] of Object.entries(raw)) {
    if (!isCodingAgentId(id) || !value || typeof value !== 'object') continue
    const choice = codingAgentRunChoice(id, value as { model?: unknown; effort?: unknown })
    if (choice.model || choice.effort) runs[id] = choice
  }
  return runs
}

/** The chat's choices with `id`'s replaced; a default-only choice removes the entry. */
export function withCodingAgentRun(runs: CodingAgentRuns | undefined, id: CodingAgentId, choice: CodingAgentRunChoice): CodingAgentRuns {
  return codingAgentRunsFrom({ ...runs, [id]: choice })
}

/** The levels the pill offers for the chosen model. */
export function codingAgentEffortsFor(catalog: CodingAgentModelCatalog, model: string): readonly string[] {
  if (!model) return catalog.defaultModelEfforts
  return catalog.models.find((option) => option.id === model)?.efforts ?? catalog.defaultModelEfforts
}

const effortLabels: Readonly<Record<string, string>> = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
}

export function codingAgentEffortLabel(effort: string): string {
  return effort ? effortLabels[effort] ?? effort : 'Default'
}

function codingAgentModelLabel(catalog: CodingAgentModelCatalog, model: string): string {
  if (!model) return 'Default'
  return catalog.models.find((option) => option.id === model)?.label ?? model
}

/** The pill's closed label: "Default", "Opus", "Opus · High", "Default · High". A default thinking level is not named. */
export function codingAgentRunChoiceLabel(catalog: CodingAgentModelCatalog, choice: CodingAgentRunChoice): string {
  const model = codingAgentModelLabel(catalog, choice.model)
  return choice.effort ? `${model} · ${codingAgentEffortLabel(choice.effort)}` : model
}

/** The pill's accessible name. */
export function codingAgentRunPickerLabel(id: CodingAgentId): string {
  return `${codingAgentLabel(id)} model and thinking`
}

/** The effort to keep after a model change: the old one when the new model takes it, else the default. */
export function effortAfterModelChange(catalog: CodingAgentModelCatalog, model: string, effort: string): string {
  return effort && codingAgentEffortsFor(catalog, model).includes(effort) ? effort : ''
}

function textField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function effortList(id: CodingAgentId, values: unknown): string[] {
  if (!Array.isArray(values)) return []
  return values
    .map((value) => (typeof value === 'string' ? value : textField((value as { effort?: unknown } | null)?.effort)))
    .filter((value) => agentEfforts[id].includes(value))
}

/** `codex debug models` JSON: the models the CLI lists (`visibility: "list"`), in its priority order. */
export function codexModelOptions(json: unknown): CodingAgentModelOption[] {
  const models = (json as { models?: unknown } | null)?.models
  if (!Array.isArray(models)) return []
  return models
    .filter((model) => model && typeof model === 'object' && (model as { visibility?: unknown }).visibility === 'list')
    .map((model) => model as Record<string, unknown>)
    .filter((model) => isCodingAgentModelId(textField(model.slug)))
    .sort((a, b) => (typeof a.priority === 'number' ? a.priority : 0) - (typeof b.priority === 'number' ? b.priority : 0))
    .map((model) => {
      const defaultEffort = textField(model.default_reasoning_level)
      return {
        id: textField(model.slug),
        label: textField(model.display_name) || textField(model.slug),
        efforts: effortList('codex', model.supported_reasoning_levels),
        ...(defaultEffort ? { defaultEffort } : {}),
      }
    })
}

/** Copilot `client.listModels()`: every model whose policy is not disabled. */
export function copilotModelOptions(list: unknown): CodingAgentModelOption[] {
  if (!Array.isArray(list)) return []
  return list
    .map((model) => (model && typeof model === 'object' ? (model as Record<string, unknown>) : {}))
    .filter((model) => isCodingAgentModelId(textField(model.id)))
    .filter((model) => textField((model.policy as { state?: unknown } | undefined)?.state) !== 'disabled')
    .map((model) => {
      const defaultEffort = textField(model.defaultReasoningEffort)
      return {
        id: textField(model.id),
        label: textField(model.name) || textField(model.id),
        efforts: effortList('copilot', model.supportedReasoningEfforts),
        ...(defaultEffort ? { defaultEffort } : {}),
      }
    })
}
