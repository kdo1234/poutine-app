import { createElement, type ReactNode } from 'react'
import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { createWorkspaceIndex } from '../test/nodeSqliteIndex'
import { personRecordFixture } from '../test/recordFixtures'
import { ReadModelTestProvider, testReadModelReader } from '../test/readModelTestClient'
import { defaultOfficialTaskExtractorConfig } from '../services/taskExtractorConfig'
import type { ModelConfig } from '../domain/types'
import { useAiTaskHelpers } from './useAiTaskHelpers'

const runModelMock = vi.hoisted(() => vi.fn())

vi.mock(import('../services/ai'), async (importOriginal) => ({ ...(await importOriginal()), runModel: runModelMock }))

describe('extraction prompt people context (READ-1)', () => {
  it('lists the vault\'s people from the read model, not the capped loaded records', async () => {
    const { index } = await createWorkspaceIndex('/vault', [], [], [
      personRecordFixture({ id: 'person_unloaded', firstName: 'Unloaded' }),
      personRecordFixture({ id: 'person_gone', firstName: 'Gone', archived: true }),
    ])
    // An eval panel is open: the roster is subscribed at render.
    const deps = new Proxy({ readModel: testReadModelReader(index), personById: new Map(), personRosterWanted: true } as Record<string, unknown>, {
      get: (target, key: string) => (key in target ? target[key] : undefined),
    })
    const wrapper = ({ children }: { children: ReactNode }) => createElement(ReadModelTestProvider, { index, children })
    const { result } = renderHook(() => useAiTaskHelpers(deps as never), { wrapper })

    // The people answer arrives from the read model after the first render.
    await waitFor(() => expect(result.current.taskEvalAssigneeContext()).toContain('- Unloaded: person_unloaded'))
    expect(result.current.taskEvalAssigneeContext()).not.toContain('person_gone')
    expect(result.current.queryPersonToolForEval('Unloaded')).toMatchObject({ items: [{ id: 'person_unloaded' }] })
    index.db.close()
  })
})

/** The hook over a real read model with the official extractor wired to the mocked model call. */
function renderExtractorHelpers(index: Awaited<ReturnType<typeof createWorkspaceIndex>>['index'], extra: Record<string, unknown> = {}) {
  const deps = new Proxy({
    readModel: testReadModelReader(index),
    personById: new Map(),
    officialTaskExtractorConfig: defaultOfficialTaskExtractorConfig,
    selectedModel: { provider: 'ollama', model: 'test' },
    taskEvalMessagesForModel: (_model: unknown, messages: unknown) => messages,
    beginModelInvocation: () => ({ id: 'invocation-1' }),
    finishModelInvocation: () => ({ id: 'record-1' }),
    failModelInvocation: () => undefined,
    ...extra,
  } as Record<string, unknown>, {
    get: (target, key: string) => (key in target ? target[key] : undefined),
  })
  const wrapper = ({ children }: { children: ReactNode }) => createElement(ReadModelTestProvider, { index, children })
  return renderHook(() => useAiTaskHelpers(deps as never), { wrapper })
}

// A chat that overrides the model extracts its tasks on that model, as its replies do.
describe('chat task extraction model', () => {
  it('runs a chat\'s extraction on the chat\'s own model, and checks that model\'s availability', async () => {
    const { index } = await createWorkspaceIndex('/vault', [], [], [])
    runModelMock.mockResolvedValue({ content: '[]', inputTokens: 1, outputTokens: 1, latencyMs: 1 })
    const appModel = { provider: 'ollama', model: 'app-model' } as ModelConfig
    const chatModel = { provider: 'ollama', model: 'chat-model' } as ModelConfig
    const modelAvailabilityError = vi.fn(() => '')
    const { result } = renderExtractorHelpers(index, { workspaceReady: true, selectedModel: appModel, modelAvailabilityError, showServerConnectionError: () => undefined })

    await result.current.runChatTaskExtractionRequest('Casey should review the plan.', undefined, { chatModel } as never)

    expect(modelAvailabilityError).toHaveBeenCalledWith(chatModel)
    expect(runModelMock).toHaveBeenCalledWith(chatModel, expect.anything(), undefined, undefined, expect.anything())
    expect(runModelMock).not.toHaveBeenCalledWith(appModel, expect.anything(), undefined, undefined, expect.anything())
    runModelMock.mockClear()
    index.db.close()
  })
})

describe('extraction assignee validation (H1)', () => {
  it('keeps assignees the vault has, follows merges, and drops invented ids — resolved through the read model', async () => {
    const { index } = await createWorkspaceIndex('/vault', [], [], [
      personRecordFixture({ id: 'person_real0001', firstName: 'Casey' }),
      personRecordFixture({ id: 'person_surv0001', firstName: 'Survivor', mergedIds: ['person_old00001'] }),
    ])
    runModelMock.mockResolvedValue({
      content: JSON.stringify([{ title: 'Review the plan', assignees: ['person_ghost001', 'person_old00001', 'person_real0001', 'person_surv0001'], urgent: false }]),
      inputTokens: 10,
      outputTokens: 1,
      latencyMs: 5,
    })
    const { result } = renderExtractorHelpers(index)

    const extracted = await result.current.runOfficialTaskExtractor('Casey should review the plan.', '2026-05-31')

    expect(extracted.result.actual[0]?.assignees).toEqual(['person_surv0001', 'person_real0001'])
    // The prompt's people context came from the read model.
    expect(JSON.stringify(runModelMock.mock.calls[0]?.[1])).toContain('person_real0001')
    index.db.close()
  })
})
