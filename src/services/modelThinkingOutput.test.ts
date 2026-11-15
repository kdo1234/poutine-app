import { describe, expect, it } from 'vitest'
import { stripModelThinking } from './modelThinkingOutput'

// Mirrors ios/PoutineMobileCore/Tests/PoutineMobileCoreTests/ModelThinkingOutputTests.swift.
describe('stripModelThinking (Qwen3/Qwen3.5 hybrid thinking on the phone)', () => {
  it('removes a closed think block before the answer', () => {
    expect(stripModelThinking('<think>\nAlex owns the budget.\n</think>\n\n- title: Send budget\n  assignees: []\n'))
      .toBe('- title: Send budget\n  assignees: []\n')
  })

  it('removes the empty think block non-thinking templates emit', () => {
    expect(stripModelThinking('<think>\n\n</think>\n\nHello there.')).toBe('Hello there.')
  })

  it('drops reasoning when the template opened the block in the prompt', () => {
    expect(stripModelThinking('Let me think about it.\n</think>\nFinal answer.')).toBe('Final answer.')
  })

  it('treats an unterminated block as no answer', () => {
    expect(stripModelThinking('Sure.<think>\nStill reasoning about the')).toBe('Sure.')
  })

  it('leaves plain answers alone', () => {
    const plain = '```yaml\n- title: Fix login outage\n```'
    expect(stripModelThinking(plain)).toBe(plain)
  })
})
