import { describe, expect, it } from 'vitest'
import { playHaptic } from './haptics'

describe('playHaptic', () => {
  it('does not throw off a native shell', () => {
    expect(() => {
      playHaptic('selection')
      playHaptic('success')
      playHaptic('light')
      playHaptic('medium')
    }).not.toThrow()
  })
})
