import { describe, expect, it } from 'vitest'
import type { ModelConfig } from '../domain/types'
import { chatOnlyModelReason, modelFromResolve, resolveModel } from './resolveModel'

const globalOllama: ModelConfig = { provider: 'ollama', model: 'llama3' }
const pinned: ModelConfig = { provider: 'ollama', model: 'gemma', baseUrl: 'http://studio.local:11434' }
const claude: ModelConfig = { provider: 'claude-code', model: 'claude-code' }

describe('resolveModel', () => {
  it('fills an Ollama model from the settings host and keeps an explicit host', () => {
    expect(resolveModel({ kind: 'global', selected: globalOllama, ollamaBaseUrl: 'http://127.0.0.1:11434' })).toEqual({
      ok: true,
      model: { provider: 'ollama', model: 'llama3', baseUrl: 'http://127.0.0.1:11434' },
      source: 'global',
    })
    expect(resolveModel({ kind: 'global', selected: pinned, ollamaBaseUrl: 'http://127.0.0.1:11434' })).toMatchObject({ ok: true, model: pinned })
    expect(resolveModel({ kind: 'global', selected: { provider: 'anthropic', model: 'claude' } })).toMatchObject({ ok: true, model: { provider: 'anthropic', model: 'claude' } })
  })

  it('follows the global model when a chat saved none, and keeps a pin', () => {
    const followed = resolveModel({ kind: 'chat', selected: globalOllama, pinned: null })
    expect(followed).toEqual({ ok: true, model: globalOllama, source: 'chat' })
    const kept = resolveModel({ kind: 'chat', selected: globalOllama, pinned })
    expect(kept).toEqual({ ok: true, model: pinned, source: 'pinned' })
  })

  it('refuses a chat-only model for background work and allows a normal one', () => {
    expect(resolveModel({ kind: 'background', selected: claude })).toEqual({ ok: false, reason: chatOnlyModelReason('claude-code') })
    expect(resolveModel({ kind: 'background', selected: { provider: 'copilot', model: 'copilot' } }).ok).toBe(false)
    expect(resolveModel({ kind: 'background', selected: { provider: 'codex', model: 'codex' } }).ok).toBe(false)
    expect(modelFromResolve({ kind: 'background', selected: globalOllama, ollamaBaseUrl: 'http://127.0.0.1:11434' }).baseUrl).toBe('http://127.0.0.1:11434')
    expect(() => modelFromResolve({ kind: 'background', selected: claude })).toThrow(chatOnlyModelReason('claude-code'))
  })

  it('uses the routine resolver and refuses a chat-only default', () => {
    const sandbox = resolveModel({
      kind: 'routine',
      routine: { actionType: 'sandbox', model: '', modelBaseUrl: '' },
      defaultModel: globalOllama,
    })
    expect(sandbox).toMatchObject({ ok: true, source: 'sandbox', model: { provider: 'agent', model: 'poutine-agent-python' } })
    const pinnedAnthropic = resolveModel({
      kind: 'routine',
      routine: { actionType: 'prompt', modelProvider: 'anthropic', model: 'claude-x', modelBaseUrl: '' },
      defaultModel: globalOllama,
    })
    expect(pinnedAnthropic).toMatchObject({ ok: true, source: 'pinned', model: { provider: 'anthropic', model: 'claude-x' } })
    const codingAgent = resolveModel({
      kind: 'routine',
      routine: { actionType: 'prompt', model: '', modelBaseUrl: '' },
      defaultModel: claude,
    })
    expect(codingAgent).toEqual({ ok: false, reason: chatOnlyModelReason('claude-code') })
  })
})
