// @vitest-environment node
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { defaultOfficialTaskExtractorConfig } from '../services/taskExtractorConfig'
import { callOfficialTaskExtractor, runChatTaskExtractionRequest } from './aiTaskRequests'
import type { ChatMessage, ModelConfig } from '../domain/types'

const runModelMock = vi.hoisted(() => vi.fn())
const platformRuntimePolicyMock = vi.hoisted(() => vi.fn(() => ({ shouldUseMobileMlxRuntime: false })))

vi.mock(import('../services/ai'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    runModel: runModelMock,
  }
})

vi.mock('./platformPolicy', () => ({
  platformRuntimePolicy: platformRuntimePolicyMock,
}))

function mlxModel(model: string): ModelConfig {
  return { provider: 'mlx', model }
}

async function callTaskExtractorHarness(options: {
  selectedModel?: ModelConfig
  taskEvalMessagesForModel?: (model: ModelConfig, messages: ChatMessage[]) => ChatMessage[]
  text?: string
} = {}) {
  const selectedModel = options.selectedModel ?? mlxModel('mlx-community/Llama-3.2-3B-Instruct-4bit')
  const taskEvalMessagesForModel = vi.fn(options.taskEvalMessagesForModel ?? ((_, messages) => messages))
  const beginModelInvocation = vi.fn(() => ({ id: 'invocation-1' }))
  const finishModelInvocation = vi.fn(() => ({ id: 'record-1' }))

  await callOfficialTaskExtractor({
    officialTaskExtractorConfig: defaultOfficialTaskExtractorConfig,
    selectedModel,
    queryPersonToolForEval: () => ({ items: [] }),
    taskEvalMessagesForModel,
    beginModelInvocation: beginModelInvocation as any,
    finishModelInvocation: finishModelInvocation as any,
    failModelInvocation: vi.fn(),
  }, 'transcript-task-suggestions', 'user_transcript_tasks', options.text ?? 'Susie needs to review the plan.', '2026-05-31')

  return {
    selectedModel,
    taskEvalMessagesForModel,
    beginModelInvocation,
    finishModelInvocation,
  }
}

describe('aiTaskRequests', () => {
  beforeEach(() => {
    runModelMock.mockReset()
    platformRuntimePolicyMock.mockReturnValue({ shouldUseMobileMlxRuntime: false })
    runModelMock.mockResolvedValue({
      content: '[]',
      inputTokens: 10,
      outputTokens: 1,
      latencyMs: 5,
    })
  })

  it('allows automatic transcript task extraction to use in-process MLX on mobile', async () => {
    platformRuntimePolicyMock.mockReturnValue({ shouldUseMobileMlxRuntime: true })
    const {
      selectedModel,
      taskEvalMessagesForModel,
      beginModelInvocation,
      finishModelInvocation,
    } = await callTaskExtractorHarness()

    expect(taskEvalMessagesForModel).toHaveBeenCalledWith(selectedModel, expect.any(Array), expect.any(Object))
    expect(beginModelInvocation).toHaveBeenCalledWith('transcript-task-suggestions', selectedModel, expect.any(Array), expect.any(Object))
    expect(runModelMock).toHaveBeenCalledWith(selectedModel, expect.any(Array), undefined, undefined, expect.any(Object))
    expect(finishModelInvocation).toHaveBeenCalled()
  })

  it('keeps only assignee ids that exist in the vault, following merges (H1)', async () => {
    runModelMock.mockResolvedValue({
      content: JSON.stringify([{ title: 'Review the plan', assignees: ['person_ghost001', 'person_old00001', 'person_real0001', 'person_surv0001'], urgent: false }]),
      inputTokens: 10,
      outputTokens: 1,
      latencyMs: 5,
    })
    const known: Record<string, string> = { person_real0001: 'person_real0001', person_old00001: 'person_surv0001', person_surv0001: 'person_surv0001' }
    const { result } = await callOfficialTaskExtractor({
      officialTaskExtractorConfig: defaultOfficialTaskExtractorConfig,
      selectedModel: mlxModel('mlx-community/Qwen3-4B-4bit'),
      queryPersonToolForEval: () => ({ items: [] }),
      resolveAssigneeId: (id) => known[id] ?? '',
      taskEvalMessagesForModel: (_model, messages) => messages,
      beginModelInvocation: vi.fn(() => ({ id: 'invocation-1' })) as any,
      finishModelInvocation: vi.fn(() => ({ id: 'record-1' })) as any,
      failModelInvocation: vi.fn(),
    }, 'transcript-task-suggestions', 'user_transcript_tasks', 'Real should review the plan.', '2026-05-31')

    expect(result.actual[0]?.assignees).toEqual(['person_surv0001', 'person_real0001'])
  })

  it('routes the official task extractor through the selected model', async () => {
    const { selectedModel, taskEvalMessagesForModel, beginModelInvocation } = await callTaskExtractorHarness({
      selectedModel: mlxModel('mlx-community/Qwen3-4B-4bit'),
      taskEvalMessagesForModel: (model, messages) => [
        ...messages,
        {
          id: 'model-marker',
          role: 'system' as const,
          createdAt: '2026-05-31T00:00:00.000Z',
          content: `model:${model.provider}:${model.model}`,
        },
      ],
    })

    expect(taskEvalMessagesForModel).toHaveBeenCalledWith(selectedModel, expect.any(Array), expect.any(Object))
    expect(beginModelInvocation).toHaveBeenCalledWith('transcript-task-suggestions', selectedModel, expect.any(Array), expect.any(Object))
    expect(runModelMock).toHaveBeenCalledWith(selectedModel, expect.arrayContaining([
      expect.objectContaining({ content: 'model:mlx:mlx-community/Qwen3-4B-4bit' }),
    ]), undefined, undefined, expect.any(Object))
  })

  it('checks availability for the selected extractor model before chat task extraction', async () => {
    const selectedModel = mlxModel('mlx-community/Qwen3-4B-4bit')
    const modelAvailabilityError = vi.fn(() => 'MLX model is not installed.')
    const runOfficialTaskExtractor = vi.fn()

    const result = await runChatTaskExtractionRequest('/tasks Review the plan', undefined, {
      workspaceReady: true,
      selectedModel,
      modelAvailabilityError,
      runOfficialTaskExtractor,
      showServerConnectionError: vi.fn(),
      chatExtractionDiscussionInput: (text) => text,
      localDateKey: () => '2026-05-31',
    })

    expect(modelAvailabilityError).toHaveBeenCalledWith(selectedModel)
    expect(runOfficialTaskExtractor).not.toHaveBeenCalled()
    expect(result.content).toBe('MLX model is not installed.')
  })
})
