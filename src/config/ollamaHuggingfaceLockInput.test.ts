import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => JSON.parse(readFileSync(`${import.meta.dirname}/../../${path}`, 'utf8'))

describe('components/locks/ollama-huggingface.in.json', () => {
  it('has a row only for an Ollama model the on-device catalog has, and a row for each of those', () => {
    const catalog = read('src/config/onDeviceModelCatalog.json') as { models: Array<{ id: string; runtime?: string }> }
    const ollamaIds = catalog.models.filter((model) => model.runtime === 'ollama').map((model) => model.id)
    const rowIds = Object.keys(read('components/locks/ollama-huggingface.in.json') as Record<string, unknown>)
    expect(rowIds.filter((id) => !catalog.models.some((model) => model.id === id)).sort()).toEqual([])
    expect(ollamaIds.filter((id) => !rowIds.includes(id)).sort()).toEqual([])
  })
})
