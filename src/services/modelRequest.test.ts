import { describe, expect, it } from 'vitest'
import { chatProviderFor } from './chatProvider'
import './modelRequest'
import { anthropicChatProvider } from './anthropicChatProvider'
import { ollamaChatProvider } from './ollamaChatProvider'
import { openAiChatProvider } from './openAiChatProvider'

describe('model request dispatch', () => {
  it.each([
    ['openai', openAiChatProvider],
    ['azure', openAiChatProvider],
    ['openaiCompatible', openAiChatProvider],
    ['ollama', ollamaChatProvider],
    ['anthropic', anthropicChatProvider],
  ] as const)('%s goes to its adapter', (kind, adapter) => {
    expect(chatProviderFor(kind)).toBe(adapter)
  })

  it('mlx has a registered local adapter that picks the device runtime per call', () => {
    expect(chatProviderFor('mlx')).toMatchObject({ kinds: ['mlx'], local: true })
  })
})
