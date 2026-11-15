import { providerDisplayName } from './harnessRegistry'
import type { ModelConfig, RoutineRecord } from './types'

/**
 * ONE resolver of the model a routine runs with (RD-3): the runner calls it, and the panel's
 * "Model" label is computed from the same function, so the label is always the model that
 * runs. A sandbox routine runs the sandboxed agent; a prompt routine its pinned model, else the
 * default model the runner is given.
 */
export const sandboxAgentModelConfig: ModelConfig = { provider: 'agent', model: 'poutine-agent-python' }

type RoutineModelFields = Pick<RoutineRecord, 'actionType' | 'modelProvider' | 'model' | 'modelBaseUrl'>

/** The routine's pinned model, or null when it has none (both a provider and a model are needed). */
export function routineModelConfig(routine: Partial<Pick<RoutineRecord, 'modelProvider' | 'model' | 'modelBaseUrl'>>): ModelConfig | null {
  if (!routine.modelProvider || !routine.model) return null
  return {
    provider: routine.modelProvider,
    model: routine.model,
    ...(routine.modelBaseUrl ? { baseUrl: routine.modelBaseUrl } : {}),
  }
}

export type ResolvedRoutineModel = { model: ModelConfig; source: 'sandbox' | 'pinned' | 'default' }

export function resolveRoutineModel(routine: RoutineModelFields, defaultModel: ModelConfig): ResolvedRoutineModel {
  if (routine.actionType === 'sandbox') return { model: sandboxAgentModelConfig, source: 'sandbox' }
  const pinned = routineModelConfig(routine)
  return pinned ? { model: pinned, source: 'pinned' } : { model: defaultModel, source: 'default' }
}

/** The panel label of the model the routine runs with: "Default — Ollama · llama3" when none is pinned. */
export function routineModelLabel(routine: RoutineModelFields, defaultModel: ModelConfig): string {
  const resolved = resolveRoutineModel(routine, defaultModel)
  if (resolved.source === 'sandbox') return 'Sandbox agent'
  const name = `${providerDisplayName(resolved.model.provider)} · ${resolved.model.model}`
  return resolved.source === 'default' ? `Default — ${name}` : name
}
