import { describe, expect, it } from 'vitest'
import { browserViewKeyFor, type BrowserViewInput } from './browserViewKeys'

function key(overrides: Partial<BrowserViewInput>): BrowserViewInput {
  return { type: 'keyDown', key: 'z', code: 'KeyZ', meta: true, control: false, shift: false, alt: false, ...overrides }
}

describe('browser panel keys (SM12)', () => {
  it('leaves undo and redo to the page and still forwards other app chords', () => {
    expect(browserViewKeyFor(key({}), 'mac')).toBeNull()
    expect(browserViewKeyFor(key({ shift: true }), 'mac')).toBeNull()
    expect(browserViewKeyFor(key({ key: 'w', code: 'KeyW' }), 'mac')).toEqual({ type: 'command', id: 'navigate.closeTab' })
  })
})
