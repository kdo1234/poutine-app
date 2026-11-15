import { describe, expect, it } from 'vitest'
import { normalizePersonContactFields } from './personRecord'

describe('normalizePersonContactFields', () => {
  it('keeps the emails, primary email and merged ids this build cannot read, as written (R9)', () => {
    const output = normalizePersonContactFields({ id: 'person_golden01', emails: ['not an email', 'X@Y.co'], primaryEmail: 'nope', mergedIds: ['bob', 'person_golden01'] })
    expect(output.emails).toEqual(['x@y.co', 'not an email'])
    expect(output.primaryEmail).toBe('nope')
    expect(output.mergedIds).toEqual(['bob'])
  })
})
