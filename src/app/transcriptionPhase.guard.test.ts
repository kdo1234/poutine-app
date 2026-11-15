import { describe, expect, it } from 'vitest'
import { transitionDictationPhase } from './transcriptionState'

describe('transitionDictationPhase', () => {
  it('discard only leaves recording, and finished only leaves transcribing', () => {
    expect(transitionDictationPhase('transcribing', 'discard')).toBe('transcribing')
    expect(transitionDictationPhase('idle', 'discard')).toBe('idle')
    expect(transitionDictationPhase('recording', 'finished')).toBe('recording')
    expect(transitionDictationPhase('idle', 'finished')).toBe('idle')
  })
})
