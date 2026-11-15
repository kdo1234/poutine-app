import { describe, expect, it } from 'vitest'
import { modelPickerGroupedRows } from '../domain/modelPickerRows'
import type { ModelConfig } from '../domain/types'
import { filterModelPickerGroups } from './modelPickerFilter'

const m = (provider: ModelConfig['provider'], model = 'x'): ModelConfig => ({ provider, model }) as ModelConfig

describe('filterModelPickerGroups', () => {
  const key = (model: ModelConfig) => `${model.provider}:${model.model}`
  const models = [m('mlx', 'Qwen-here'), m('mlx', 'gemma-missing'), m('claude-code', 'claude'), m('anthropic', 'sonnet')]
  const groups = modelPickerGroupedRows(models, (model) => (model.model === 'gemma-missing' ? 'not downloaded' : ''))
  const names = (filtered: ReturnType<typeof filterModelPickerGroups>) => filtered.flatMap((entry) => entry.rows.map((row) => row.model.model))

  it('hides models not installed unless asked, keeping the chosen one', () => {
    expect(names(filterModelPickerGroups(groups, { query: '', showUninstalled: false, keyOf: key }))).toEqual(['Qwen-here', 'sonnet', 'claude'])
    expect(names(filterModelPickerGroups(groups, { query: '', showUninstalled: true, keyOf: key }))).toContain('gemma-missing')
    expect(names(filterModelPickerGroups(groups, { query: '', showUninstalled: false, keepKey: 'mlx:gemma-missing', keyOf: key }))).toContain('gemma-missing')
  })

  it('hides a model whose component is not installed', () => {
    const install = modelPickerGroupedRows([m('ollama', 'llama')], () => 'Ollama is not set up. Install it in Settings → Components.')
    expect(filterModelPickerGroups(install, { query: '', showUninstalled: false, keyOf: key })).toEqual([])
  })

  it('matches every typed word against the name or the group', () => {
    expect(names(filterModelPickerGroups(groups, { query: 'QWEN', showUninstalled: false, keyOf: key }))).toEqual(['Qwen-here'])
    expect(names(filterModelPickerGroups(groups, { query: 'coding agents', showUninstalled: false, keyOf: key }))).toEqual(['claude'])
    expect(names(filterModelPickerGroups(groups, { query: 'gemma', showUninstalled: false, keyOf: key }))).toEqual([])
  })
})
