import { describe, expect, it } from 'vitest'
import { markdownFieldsByKind, markdownFieldsOf } from './markdownFields'

describe('markdown field marking (KIND-2)', () => {
  it('marks exactly the expected fields, so no other text field is scanned', () => {
    expect(markdownFieldsByKind).toEqual({
      card: ['front', 'back'], note: ['body'], project: ['description'], report: ['body'], routine: ['prompt'],
      source: ['readableText'], study: ['notebook'], team: ['description'], transcript: ['transcript'],
    })
  })

  it('marks nothing on an unknown kind', () => {
    expect(markdownFieldsOf('nope')).toEqual([])
  })
})
