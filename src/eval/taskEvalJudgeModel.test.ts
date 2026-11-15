// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { ModelConfig } from '../domain/types'
import { testEvalConfigFile } from '../test/appTestUtils'
import { resolveTaskEvalJudgeModel, taskEvalJudgeModelSummary } from './taskEvalJudgeModel'

describe('task eval judge model config', () => {
  const evaluatedModel: ModelConfig = { provider: 'ollama', model: 'deepseek-r1:8b', baseUrl: 'http://localhost:11434' }
  const availableModels: ModelConfig[] = [
    evaluatedModel,
    { provider: 'ollama', model: 'qwen3.6:27b', baseUrl: 'http://localhost:11434' },
    { provider: 'ollama', model: 'gemma4:26b', baseUrl: 'http://localhost:11434' },
  ]

  it('defaults to qwen3.6:27b as the judge model', () => {
    const config = testEvalConfigFile({
      judgeModelMode: undefined,
      judgeModelProvider: undefined,
      judgeModel: undefined,
      judgeModelBaseUrl: undefined,
    })

    expect(resolveTaskEvalJudgeModel(config, evaluatedModel, availableModels)).toEqual(availableModels[1])
    expect(taskEvalJudgeModelSummary(config)).toBe('judge ollama:qwen3.6:27b')
  })

  it('can be configured to let the evaluated model judge itself', () => {
    const config = testEvalConfigFile({ judgeModelMode: 'self' })

    expect(resolveTaskEvalJudgeModel(config, evaluatedModel, availableModels)).toEqual(evaluatedModel)
    expect(taskEvalJudgeModelSummary(config)).toBe('judge self')
  })

  it('resolves a custom configured judge model from available models', () => {
    const config = testEvalConfigFile({
      judgeModelMode: 'configured',
      judgeModelProvider: 'ollama',
      judgeModel: 'gemma4:26b',
    })

    expect(resolveTaskEvalJudgeModel(config, evaluatedModel, availableModels)).toEqual(availableModels[2])
    expect(taskEvalJudgeModelSummary(config)).toBe('judge ollama:gemma4:26b')
  })
})
