import { describe, expect, it } from 'vitest'
import {
  chatCodingAgentRun,
  codexModelOptions,
  codingAgentRunsFrom,
  withCodingAgentRun,
  codingAgentCatalog,
  codingAgentEffortsFor,
  codingAgentRunChoice,
  codingAgentRunChoiceLabel,
  codingAgentStaticCatalog,
  copilotModelOptions,
  effortAfterModelChange,
} from './codingAgentModels'

describe('codingAgentRunChoice', () => {
  it('keeps a plain model id and an effort the agent names', () => {
    expect(codingAgentRunChoice('claude-code', { model: ' opus ', effort: 'high' })).toEqual({ model: 'opus', effort: 'high' })
    expect(codingAgentRunChoice('codex', { model: 'gpt-6-luna', effort: 'minimal' })).toEqual({ model: 'gpt-6-luna', effort: 'minimal' })
  })

  it('drops a model that could be read as a flag or carries spaces or quotes', () => {
    for (const model of ['--dangerously-bypass', 'opus high', 'a"b', 'x\ny', 'a'.repeat(81)]) {
      expect(codingAgentRunChoice('codex', { model, effort: '' }).model).toBe('')
    }
  })

  it('drops an effort outside the agent SDK enum, and anything not a string', () => {
    expect(codingAgentRunChoice('claude-code', { model: 'opus', effort: 'minimal' }).effort).toBe('')
    expect(codingAgentRunChoice('copilot', { model: 1, effort: ['high'] })).toEqual({ model: '', effort: '' })
    expect(codingAgentRunChoice('copilot', null)).toEqual({ model: '', effort: '' })
  })
})

describe('catalog', () => {
  it('lists Claude Code aliases statically and nothing for Codex until listed', () => {
    expect(codingAgentStaticCatalog('claude-code').models.map((model) => model.id)).toEqual(['opus', 'sonnet', 'haiku', 'fable'])
    expect(codingAgentStaticCatalog('codex').models).toEqual([])
    const listed = [{ id: 'gpt-6-luna', label: 'GPT-6 Luna', efforts: ['low', 'high'] }]
    expect(codingAgentCatalog('codex', listed).models).toEqual(listed)
    expect(codingAgentCatalog('codex', []).models).toEqual([])
  })

  it('offers the chosen model\'s levels and keeps an effort only when the new model takes it', () => {
    const catalog = codingAgentCatalog('codex', [
      { id: 'a', label: 'A', efforts: ['low', 'high'] },
      { id: 'b', label: 'B', efforts: [] },
    ])
    expect(codingAgentEffortsFor(catalog, 'a')).toEqual(['low', 'high'])
    expect(codingAgentEffortsFor(catalog, 'b')).toEqual([])
    expect(codingAgentEffortsFor(catalog, '')).toEqual(catalog.defaultModelEfforts)
    expect(effortAfterModelChange(catalog, 'a', 'high')).toBe('high')
    expect(effortAfterModelChange(catalog, 'b', 'high')).toBe('')
  })

  it('labels the pill', () => {
    const catalog = codingAgentStaticCatalog('claude-code')
    expect(codingAgentRunChoiceLabel(catalog, { model: '', effort: '' })).toBe('Default')
    expect(codingAgentRunChoiceLabel(catalog, { model: 'opus', effort: 'xhigh' })).toBe('Opus · Extra high')
    expect(codingAgentRunChoiceLabel(catalog, { model: 'sonnet', effort: '' })).toBe('Sonnet')
    expect(codingAgentRunChoiceLabel(catalog, { model: '', effort: 'high' })).toBe('Default · High')
    expect(codingAgentRunChoiceLabel(catalog, { model: 'claude-x', effort: 'low' })).toBe('claude-x · Low')
  })
})

describe('listings', () => {
  it('reads the listed Codex models in priority order with their reasoning levels', () => {
    const json = {
      models: [
        { slug: 'second', display_name: 'Second', visibility: 'list', priority: 2, supported_reasoning_levels: [{ effort: 'low' }, { effort: 'bogus' }] },
        { slug: 'hidden', display_name: 'Hidden', visibility: 'hide', priority: 0 },
        { slug: 'first', display_name: 'First', visibility: 'list', priority: 1, default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'xhigh' }] },
        { slug: '-bad', visibility: 'list' },
      ],
    }
    expect(codexModelOptions(json)).toEqual([
      { id: 'first', label: 'First', efforts: ['medium', 'xhigh'], defaultEffort: 'medium' },
      { id: 'second', label: 'Second', efforts: ['low'] },
    ])
    expect(codexModelOptions({})).toEqual([])
    expect(codexModelOptions(null)).toEqual([])
  })

  it('reads Copilot models and leaves out a disabled one', () => {
    expect(copilotModelOptions([
      { id: 'claude-sonnet-4.6', name: 'Claude Sonnet 4.6', supportedReasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'high' },
      { id: 'gpt-x', name: 'GPT X', policy: { state: 'disabled' } },
      { id: 'plain', name: '' },
    ])).toEqual([
      { id: 'claude-sonnet-4.6', label: 'Claude Sonnet 4.6', efforts: ['low', 'high'], defaultEffort: 'high' },
      { id: 'plain', label: 'plain', efforts: [] },
    ])
    expect(copilotModelOptions('nope')).toEqual([])
  })
})

describe('a chat\'s agent choices', () => {
  it('reads one entry per known agent, checked, and drops default-only entries', () => {
    expect(codingAgentRunsFrom({
      'claude-code': { model: 'opus', effort: 'high' },
      codex: { model: '', effort: '' },
      copilot: { model: '--bad', effort: 'low' },
      ollama: { model: 'qwen', effort: 'high' },
    })).toEqual({ 'claude-code': { model: 'opus', effort: 'high' }, copilot: { model: '', effort: 'low' } })
    expect(codingAgentRunsFrom(null)).toEqual({})
    expect(codingAgentRunsFrom(['opus'])).toEqual({})
  })

  it('replaces one agent\'s entry and leaves the others; back to defaults removes it', () => {
    const runs = withCodingAgentRun({ codex: { model: 'gpt-6-luna', effort: '' } }, 'claude-code', { model: 'sonnet', effort: 'low' })
    expect(runs).toEqual({ codex: { model: 'gpt-6-luna', effort: '' }, 'claude-code': { model: 'sonnet', effort: 'low' } })
    expect(withCodingAgentRun(runs, 'codex', { model: '', effort: '' })).toEqual({ 'claude-code': { model: 'sonnet', effort: 'low' } })
    expect(chatCodingAgentRun(runs, 'copilot')).toEqual({ model: '', effort: '' })
    expect(chatCodingAgentRun(undefined, 'codex')).toEqual({ model: '', effort: '' })
  })
})
