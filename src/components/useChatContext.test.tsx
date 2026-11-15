import { recordWithDefaults } from '../domain/newRecord'
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ModelConfig, PersonRecord, ProjectRecord } from '../domain/types'
import { modelSelectKey } from '../services/ai'
import { useChatContext } from './useChatContext'
import { fakeReadModelView } from '../test/readModelTestClient'

const selectedModel: ModelConfig = { provider: 'ollama', model: 'qwen3.6:27b' }
const alternateModel: ModelConfig = { provider: 'ollama', model: 'llama3.2:3b' }
const personRecords: PersonRecord[] = [
  { id: 'person_alex', firstName: 'Alex', lastName: '', favorite: false, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
]
const projectRecords: ProjectRecord[] = [
  recordWithDefaults('project', { id: 'project_alpha', name: 'Alpha', description: '', ownerId: '', members: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }),
]

function renderChatContextHook() {
  return renderHook(() => useChatContext({
    byId: {
      person: new Map(personRecords.map((person) => [person.id, person])),
      project: new Map(projectRecords.map((project) => [project.id, project])),
      paper: new Map(),
      source: new Map(),
      task: new Map(),
      note: new Map(),
      transcript: new Map(),
    },
    readModelView: fakeReadModelView({}),
    selectedModel,
    availableModels: [selectedModel, alternateModel],
    selectedModelKey: modelSelectKey(selectedModel),
  }))
}

describe('useChatContext', () => {
  it('scopes context, extraction mode, and model overrides by chat id', () => {
    const { result } = renderChatContextHook()

    act(() => {
      result.current.chatContextForChat('chat_a').setChatContextPersonId('person_alex')
      result.current.chatContextForChat('chat_a').setChatExtractionMode('extract_tasks')
      result.current.chatContextForChat('chat_a').setChatModelKey(modelSelectKey(alternateModel))
      result.current.chatContextForChat('chat_b').setChatContextProjectId('project_alpha')
    })

    expect(result.current.chatContextForChat('chat_a').chatContextState).toMatchObject({
      personId: 'person_alex',
      mode: 'extract_tasks',
      model: { provider: 'ollama', model: 'llama3.2:3b' },
    })
    expect(result.current.chatContextForChat('chat_a').chatContextState).not.toHaveProperty('projectId')
    // chat_b never picked a model: it runs on the app's model, which is not written into its context (FR49).
    expect(result.current.chatContextForChat('chat_b').chatContextState).toEqual({ projectId: 'project_alpha' })
    expect(result.current.chatContextForChat('chat_b').chatModel).toMatchObject({ provider: 'ollama', model: 'qwen3.6:27b' })
    expect(result.current.chatContextForChat('chat_b').chatContextState).not.toHaveProperty('personId')
    expect(result.current.chatContextForChat('chat_b').chatContextState).not.toHaveProperty('mode')
  })

  it('keeps each chat\'s coding-agent model and thinking level its own, per agent, and in its context', () => {
    const { result } = renderChatContextHook()

    act(() => {
      result.current.chatContextForChat('chat_a').setChatAgentRun('claude-code', { model: 'opus', effort: 'high' })
    })
    act(() => {
      result.current.chatContextForChat('chat_a').setChatAgentRun('codex', { model: 'gpt-6-luna', effort: '' })
      result.current.chatContextForChat('chat_b').setChatAgentRun('claude-code', { model: 'sonnet', effort: '' })
    })

    expect(result.current.chatContextForChat('chat_a').chatAgentRuns).toEqual({
      'claude-code': { model: 'opus', effort: 'high' },
      codex: { model: 'gpt-6-luna', effort: '' },
    })
    expect(result.current.chatContextForChat('chat_a').chatContextState.agentRuns).toEqual(result.current.chatContextForChat('chat_a').chatAgentRuns)
    expect(result.current.chatContextForChat('chat_b').chatAgentRuns).toEqual({ 'claude-code': { model: 'sonnet', effort: '' } })
    // Back to both defaults removes the entry, and an empty set leaves the context without the key.
    act(() => {
      result.current.chatContextForChat('chat_b').setChatAgentRun('claude-code', { model: '', effort: '' })
    })
    expect(result.current.chatContextForChat('chat_b').chatContextState).not.toHaveProperty('agentRuns')
  })

  it('keeps the chat on its model when asked for a key that is no longer on offer', () => {
    const { result } = renderChatContextHook()

    act(() => {
      result.current.chatContextForChat('chat_a').setChatModelKey(modelSelectKey(alternateModel))
    })
    act(() => {
      result.current.chatContextForChat('chat_a').setChatModelKey('ollama:gone-model:1b')
    })

    expect(result.current.chatContextForChat('chat_a').chatModelKey).toBe(modelSelectKey(alternateModel))
    expect(result.current.chatContextForChat('chat_a').chatModel).toMatchObject({ model: 'llama3.2:3b' })
  })

  it('keeps an object of a kind without a dedicated slot through restore and save', () => {
    const { result } = renderChatContextHook()

    act(() => {
      result.current.restoreChatContextForChat('chat_team', { objectKind: 'team', objectId: 'team_core' })
    })

    const scope = result.current.chatContextForChat('chat_team')
    expect(scope.chatContextObjectKind).toBe('team')
    expect(scope.chatContextObjectId).toBe('team_core')
    expect(scope.chatContextState).toMatchObject({ objectKind: 'team', objectId: 'team_core' })
    expect(scope.chatContextChatId).toBe('')
  })

  it('restores saved context only for the requested chat id', () => {
    const { result } = renderChatContextHook()

    act(() => {
      result.current.restoreChatContextForChat('chat_a', { personId: 'person_alex', model: alternateModel })
      result.current.restoreChatContextForChat('chat_b', { projectId: 'project_alpha', model: selectedModel })
    })

    expect(result.current.chatContextForChat('chat_a').chatContextState).toMatchObject({
      personId: 'person_alex',
      model: { provider: 'ollama', model: 'llama3.2:3b' },
    })
    expect(result.current.chatContextForChat('chat_b').chatContextState).toMatchObject({
      projectId: 'project_alpha',
      model: { provider: 'ollama', model: 'qwen3.6:27b' },
    })
  })

  it('chooses one of two hosts that share a model name, and does not replace a host that is not listed yet', () => {
    const macA: ModelConfig = { provider: 'ollama', model: 'gemma4:12b', baseUrl: 'http://mac-a.local:11434' }
    const macB: ModelConfig = { provider: 'ollama', model: 'gemma4:12b', baseUrl: 'http://mac-b.local:11434' }
    const absent: ModelConfig = { provider: 'ollama', model: 'gemma4:12b', baseUrl: 'http://mac-c.local:11434' }
    const { result } = renderHook(() => useChatContext({
      byId: {
        person: new Map(),
        project: new Map(),
        paper: new Map(),
        source: new Map(),
        task: new Map(),
        note: new Map(),
        transcript: new Map(),
      },
      readModelView: fakeReadModelView({}),
      selectedModel,
      availableModels: [selectedModel, macA, macB],
      selectedModelKey: modelSelectKey(selectedModel),
    }))

    act(() => {
      result.current.chatContextForChat('chat_b').setChatModelKey(modelSelectKey(macB))
      result.current.restoreChatContextForChat('chat_absent', { model: absent })
    })

    expect(result.current.chatContextForChat('chat_b').chatContextState.model).toEqual(macB)
    expect(result.current.chatContextForChat('chat_b').chatSavedModel).toEqual(macB)
    expect(result.current.chatContextForChat('chat_absent').chatContextState.model).toEqual(absent)
    // The inventory reads this, not a same-name model the picker already lists on another host.
    expect(result.current.chatContextForChat('chat_absent').chatSavedModel).toEqual(absent)
    expect(result.current.chatContextForChat('chat_absent').chatSavedModel).not.toEqual(macA)
    expect(result.current.chatContextForChat('chat_absent').chatContextState.model).not.toEqual(selectedModel)
  })
})
