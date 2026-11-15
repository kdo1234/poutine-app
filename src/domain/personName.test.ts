import { describe, expect, it } from 'vitest'
import { personNameFromParts } from './personName'

describe('personNameFromParts', () => {
  it('joins the trimmed parts and drops an empty one', () => {
    expect(personNameFromParts(' Alex ', ' Morgan ')).toBe('Alex Morgan')
    expect(personNameFromParts('Alex', '')).toBe('Alex')
    expect(personNameFromParts('  ', '  ')).toBe('')
  })
})
