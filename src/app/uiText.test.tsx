import { describe, expect, it } from 'vitest'
import { chatSearchPreview } from './uiText'

describe('search highlight text (X4)', () => {
  it('opens a chat preview at the first accent-folded match', () => {
    expect(chatSearchPreview(`${'x '.repeat(40)}Rendez-vous à l'École`, 'ecole').startsWith('...')).toBe(true)
  })
})
