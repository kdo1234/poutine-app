import { afterEach, describe, expect, it } from 'vitest'
import type { LlmEngine, SpeechEngine } from './engineTypes'
import { clearEngineRegistryForTests, llmEngine, llmEngines, registerLlmEngine, registerSpeechEngine, speechEngine, speechEngines, subscribeEngineRegistry } from './engineRegistry'

const speech = { id: 'apple-speechanalyzer', label: 'Apple', local: true } as SpeechEngine
const llm = { id: 'apple-fm', label: 'FM', local: true } as LlmEngine

describe('engine registry', () => {
  afterEach(() => clearEngineRegistryForTests())

  it('registers engines by id, notifies subscribers, and unregisters', () => {
    let changes = 0
    const unsubscribe = subscribeEngineRegistry(() => { changes += 1 })
    const unregister = registerSpeechEngine(speech)
    registerLlmEngine(llm)
    expect(speechEngine('apple-speechanalyzer')).toBe(speech)
    expect(llmEngine('apple-fm')).toBe(llm)
    expect(speechEngines()).toEqual([speech])
    expect(llmEngines()).toEqual([llm])
    unregister()
    expect(speechEngine('apple-speechanalyzer')).toBeUndefined()
    expect(changes).toBe(3)
    unsubscribe()
  })
})
