import { describe, expect, it } from 'vitest'
import { effectiveOllamaModelSource, ollamaModelSourceLine, ollamaModelSourceSummary, withOllamaModelOverride, type OllamaModelSourceChoice } from './ollamaModelSource'
import { onDeviceModelCatalog } from './onDeviceModels'

describe('where an Ollama model downloads from (item 9.2c)', () => {
  const choice: OllamaModelSourceChoice = { default: 'huggingface', overrides: { 'llama3.2:3b': 'ollama' } }

  it('an override wins over the device-wide choice, and clearing it falls back to that choice', () => {
    expect(effectiveOllamaModelSource(choice, 'llama3.2:3b')).toBe('ollama')
    expect(effectiveOllamaModelSource(choice, 'gemma4:12b')).toBe('huggingface')
    const cleared = withOllamaModelOverride(choice, 'llama3.2:3b', 'default')
    expect(cleared).toEqual({ default: 'huggingface', overrides: {} })
    expect(withOllamaModelOverride(cleared, 'gemma4:12b', 'ollama').overrides).toEqual({ 'gemma4:12b': 'ollama' })
  })

  it('says which Hugging Face source and which files a download uses', () => {
    const gemma = onDeviceModelCatalog().find((entry) => entry.id === 'gemma4:12b')!
    expect(ollamaModelSourceLine(gemma, 'ollama', null)).toBe('Downloads from Ollama')
    expect(ollamaModelSourceLine(gemma, 'huggingface', { url: 'https://huggingface.co', custom: false })).toMatch(/^Downloads from huggingface\.co: lmstudio-community\/gemma-4-12B-it-GGUF, 7\.\d GB$/)
    expect(ollamaModelSourceLine({ ...gemma, huggingFace: undefined }, 'huggingface', null)).toBe('Not available from Hugging Face')
    expect(ollamaModelSourceSummary('huggingface', { url: 'https://h.example/artifactory/api/huggingfaceml/hf', custom: true })).toContain('your mirror https://h.example/artifactory/api/huggingfaceml/hf')
    expect(ollamaModelSourceSummary('ollama', null)).toBe('Ollama downloads each model from its own registry.')
  })
})
