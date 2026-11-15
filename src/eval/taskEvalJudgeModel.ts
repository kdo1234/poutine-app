import type { ModelConfig, ProviderKind } from '../domain/types'
import type { TaskEvalConfigFile, TaskEvalJudgeModelMode } from '../app/types'
import { catalogModelRoles, defaultOllamaBaseUrl } from '../config/appConfig'

const defaultTaskEvalJudgeModelProvider: ProviderKind = 'ollama'
/** The catalog's evalJudge role. */
const defaultTaskEvalJudgeModel = catalogModelRoles.evalJudge
export const defaultTaskEvalJudgeModelBaseUrl = defaultOllamaBaseUrl
const defaultTaskEvalJudgeModelMode: TaskEvalJudgeModelMode = 'configured'

const providerKinds = new Set<ProviderKind>(['openai', 'openaiCompatible', 'ollama'])

function taskEvalJudgeModelMode(config: Pick<TaskEvalConfigFile, 'judgeModelMode'> | undefined): TaskEvalJudgeModelMode {
  return config?.judgeModelMode === 'self' ? 'self' : defaultTaskEvalJudgeModelMode
}

function taskEvalConfiguredJudgeModel(config: Pick<TaskEvalConfigFile, 'judgeModelProvider' | 'judgeModel' | 'judgeModelBaseUrl'> | undefined): ModelConfig {
  const provider = providerKinds.has(config?.judgeModelProvider as ProviderKind)
    ? config?.judgeModelProvider as ProviderKind
    : defaultTaskEvalJudgeModelProvider
  const model = config?.judgeModel?.trim() || defaultTaskEvalJudgeModel
  const baseUrl = config?.judgeModelBaseUrl?.trim() || (provider === 'ollama' ? defaultTaskEvalJudgeModelBaseUrl : undefined)
  return baseUrl ? { provider, model, baseUrl } : { provider, model }
}

export function resolveTaskEvalJudgeModel(config: TaskEvalConfigFile, evaluatedModel: ModelConfig, availableModels: ModelConfig[]) {
  if (taskEvalJudgeModelMode(config) === 'self') return evaluatedModel
  const configured = taskEvalConfiguredJudgeModel(config)
  return availableModels.find((model) =>
    model.provider === configured.provider
    && model.model === configured.model
    && (!configured.baseUrl || !model.baseUrl || model.baseUrl === configured.baseUrl)
  ) ?? configured
}

export function taskEvalJudgeModelSummary(config: TaskEvalConfigFile | null | undefined) {
  if (!config) return `judge ${defaultTaskEvalJudgeModelProvider}:${defaultTaskEvalJudgeModel}`
  if (taskEvalJudgeModelMode(config) === 'self') return 'judge self'
  const configured = taskEvalConfiguredJudgeModel(config)
  return `judge ${configured.provider}:${configured.model}`
}
