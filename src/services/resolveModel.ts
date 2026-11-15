import { harnessRegistry, isProviderKind } from '../domain/harnessRegistry'
import { resolveRoutineModel } from '../domain/routineModel'
import type { ModelConfig, RoutineRecord } from '../domain/types'
import { modelWithEffectiveOllamaBaseUrl } from './aiCore'

/**
 * The one desktop model resolver. Chat follows the global model when the chat
 * saved none (a pin is the saved model). A background call, including a routine,
 * cannot take a chat-only coding agent. Pass `ollamaBaseUrl` when the caller
 * still has the settings host; omit it when `selected` is already the effective
 * model, so a saved host is left as it is.
 */
export type ResolveModelScope =
  | { kind: 'global'; selected: ModelConfig; ollamaBaseUrl?: string }
  | { kind: 'chat'; selected: ModelConfig; pinned: ModelConfig | null; ollamaBaseUrl?: string }
  | { kind: 'routine'; routine: Pick<RoutineRecord, 'actionType' | 'modelProvider' | 'model' | 'modelBaseUrl'>; defaultModel: ModelConfig }
  | { kind: 'background'; selected: ModelConfig; ollamaBaseUrl?: string }

export type ResolvedModel =
  | { ok: true; model: ModelConfig; source: 'global' | 'chat' | 'pinned' | 'default' | 'sandbox' }
  | { ok: false; reason: string }

/** The same sentence runModel throws for a coding agent used outside chat. */
export function chatOnlyModelReason(provider: string): string {
  return `${provider} works in chat only. Choose another model for this task in Settings.`
}

export function resolveModel(scope: ResolveModelScope): ResolvedModel {
  if (scope.kind === 'routine') {
    const resolved = resolveRoutineModel(scope.routine, scope.defaultModel)
    return allowBackground(resolved.model, resolved.source)
  }
  const selected = withHost(scope.selected, scope.ollamaBaseUrl)
  if (scope.kind === 'chat') {
    if (!scope.pinned) return { ok: true, model: selected, source: 'chat' }
    return { ok: true, model: withHost(scope.pinned, scope.ollamaBaseUrl), source: 'pinned' }
  }
  if (scope.kind === 'background') return allowBackground(selected, 'global')
  return { ok: true, model: selected, source: 'global' }
}

/** The model, or a throw of the chat-only reason. Chat and global scopes do not throw. */
export function modelFromResolve(scope: ResolveModelScope): ModelConfig {
  const resolved = resolveModel(scope)
  if (!resolved.ok) throw new Error(resolved.reason)
  return resolved.model
}

function withHost(model: ModelConfig, ollamaBaseUrl: string | undefined): ModelConfig {
  return ollamaBaseUrl === undefined ? model : modelWithEffectiveOllamaBaseUrl(model, ollamaBaseUrl)
}

function allowBackground(model: ModelConfig, source: 'global' | 'pinned' | 'default' | 'sandbox'): ResolvedModel {
  if (isProviderKind(model.provider) && harnessRegistry[model.provider].chatOnly) {
    return { ok: false, reason: chatOnlyModelReason(model.provider) }
  }
  return { ok: true, model, source }
}
