import { describe, expect, it } from 'vitest'
import { transitionDictationPhase, type DictationPhase } from './transcriptionState'

describe('transitionDictationPhase', () => {
  it('names the legal dictation states and refuses recording and transcribing together', () => {
    const steps: Array<[DictationPhase, Parameters<typeof transitionDictationPhase>[1], DictationPhase]> = [
      ['idle', 'started', 'recording'],
      ['recording', 'stop', 'transcribing'],
      ['transcribing', 'started', 'transcribing'],
      ['transcribing', 'finished', 'idle'],
      ['recording', 'discard', 'idle'],
      ['idle', 'stop', 'idle'],
      ['recording', 'reset', 'idle'],
    ]
    for (const [phase, event, next] of steps) expect(transitionDictationPhase(phase, event)).toBe(next)
  })
})
