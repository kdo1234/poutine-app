import { describe, expect, it } from 'vitest'
import { createdAtChangeError } from './objectSchemas'

describe('createdAtChangeError', () => {
  const kept = '2026-05-09T00:00:00.000Z'
  const changed = '2020-01-01T00:00:00.000Z'

  it('treats blank space as no stamp and the same unparseable text as unchanged', () => {
    expect(createdAtChangeError({ id: 'note_a', createdAt: kept }, { id: 'note_a', createdAt: '   ' })).toMatch(/→ none/)
    expect(createdAtChangeError({ id: 'note_a', createdAt: '   ' }, { id: 'note_a', createdAt: changed })).toBeNull()
    expect(createdAtChangeError({ id: 'note_a', createdAt: 'not-a-date' }, { id: 'note_a', createdAt: 'not-a-date' })).toBeNull()
    expect(createdAtChangeError(
      { id: 'note_a', createdAt: `  ${kept}  ` },
      { id: 'note_a', createdAt: kept },
    )).toBeNull()
  })

  it('names the next id when it is text, otherwise the previous id, otherwise this object', () => {
    const previous = { id: 'note_old', createdAt: kept }
    expect(createdAtChangeError(previous, { id: 'note_new', createdAt: changed })).toMatch(/Refusing to save note_new:/)
    expect(createdAtChangeError(previous, { id: 7, createdAt: changed })).toMatch(/Refusing to save note_old:/)
    expect(createdAtChangeError({ id: 7, createdAt: kept }, { createdAt: changed })).toMatch(/Refusing to save this object:/)
    expect(createdAtChangeError({ createdAt: kept }, { createdAt: changed })).toMatch(/Refusing to save this object:/)
  })
})
