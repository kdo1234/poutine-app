import { describe, expect, it } from 'vitest'
import { componentReadinessReason, modelPickerGroup, modelPickerGroupedRows, modelPickerLabel, modelSetupAction } from './modelPickerRows'
import { componentStatuses } from './componentStatus'
import { modelResponseAttribution } from './modelResponseLog'
import type { ModelConfig } from './types'

const at = '2026-11-01T10:00:00.000Z'
const m = (provider: ModelConfig['provider'], model = 'x'): ModelConfig => ({ provider, model }) as ModelConfig

describe('model picker rows', () => {
  it.each([
    ['mlx', 'On this device'], ['ollama', 'Ollama'], ['anthropic', 'API'], ['openaiCompatible', 'API'],
    ['claude-code', 'Coding agents'], ['codex', 'Coding agents'], ['agent', 'Poutine Agent'],
  ] as const)('puts %s under %s', (provider, group) => {
    expect(modelPickerGroup(m(provider))).toBe(group)
  })

  it('puts only a model that can run under On this device', () => {
    expect(modelPickerGroup(m('mlx'), false)).toBe('Not on this device')
    const groups = modelPickerGroupedRows([m('mlx', 'here'), m('mlx', 'missing')], (model) => (model.model === 'missing' ? 'not downloaded' : ''))
    expect(groups.map((entry) => entry.group)).toEqual(['On this device', 'Not on this device'])
    expect(groups[1]?.rows[0]?.setup?.label).toBe('Open Settings → Models')
  })

  it('orders the groups, leaves empty ones out and greys a not-ready row with its setup step', () => {
    const groups = modelPickerGroupedRows([m('anthropic', 'a'), m('ollama', 'o'), m('anthropic', 'b')], (model) => (model.model === 'a' ? 'no key' : ''))
    expect(groups.map((entry) => entry.group)).toEqual(['Ollama', 'API'])
    expect(groups[1]?.rows.map((row) => [row.model.model, row.ready, row.setup?.kind ?? null])).toEqual([['a', false, 'add-key'], ['b', true, null]])
  })

  it('offers Install… for an MLX model whose component is not set up, and Settings → Models otherwise', () => {
    const statuses = componentStatuses({}, at)
    const reason = componentReadinessReason(m('mlx'), statuses)
    expect(reason).toContain('Settings → Components')
    expect(modelSetupAction(m('mlx'), reason)).toEqual({ kind: 'install', label: 'Install…', rowIds: ['mlx-lm'] })
    expect(componentReadinessReason(m('mlx'), componentStatuses({ mlx: { state: 'stopped', checkedAt: at } }, at))).toBe('')
    expect(componentReadinessReason(m('anthropic'), statuses)).toBe('')
    expect(modelSetupAction(m('codex'), 'Codex is not installed.')).toEqual({ kind: 'open-models', label: 'Open Settings → Models' })
    expect(modelSetupAction(m('codex'), '')).toBeNull()
  })
})

describe('reply attribution', () => {
  it('names the harness and model from the saved response, and nothing for an unknown record', () => {
    expect(modelResponseAttribution({ provider: 'anthropic', model: 'claude-sonnet-4-6', latency_ms: 5 })).toBe('Anthropic · claude-sonnet-4-6')
    expect(modelResponseAttribution({ provider: 'codex', model: 'codex' })).toBe('Codex')
    // A coding agent that names the model it ran is credited with that exact version.
    expect(modelResponseAttribution({ provider: 'claude-code', model: 'claude-code', served_model: 'claude-opus-5-5' })).toBe('Claude · claude-opus-5-5')
    expect(modelResponseAttribution({ provider: 'codex', model: 'codex', served_model: ' ' })).toBe('Codex')
    expect(modelResponseAttribution({ provider: 'nope', model: 'x' })).toBe('')
    expect(modelResponseAttribution(undefined)).toBe('')
  })
})

describe('modelPickerLabel', () => {
  it('drops the local host, the live status and the MLX prefix, and keeps a remote host', () => {
    expect(modelPickerLabel({ provider: 'ollama', model: 'gemma4:12b' } as ModelConfig, 'ollama · gemma4:12b · http://localhost:11434 · Installed')).toBe('ollama · gemma4:12b')
    expect(modelPickerLabel({ provider: 'mlx', model: 'x' } as ModelConfig, 'MLX · Qwen3.5-2B-4bit')).toBe('Qwen3.5-2B-4bit')
    const remote = { provider: 'ollama', model: 'm', baseUrl: 'http://other.example:11434' } as ModelConfig
    expect(modelPickerLabel(remote, 'ollama · m · http://other.example:11434')).toBe('ollama · m · http://other.example:11434')
  })
})
