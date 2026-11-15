import { describe, expect, it } from 'vitest'
import contract from '../../shared/contracts/person/self-alias-cases.json' with { type: 'json' }
import { currentUserReferencePersonId } from './references'

// TS half of shared/contracts/person/self-alias-cases.json. Swift
// digitalPageCurrentUserAliasPersonId (DigitalPaperSelfAliasContractTests) asserts
// the same cases, returning nil where this returns ''.
describe('self-alias contract (shared/contracts/person/self-alias-cases.json)', () => {
  it.each(contract.cases.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
    expect(currentUserReferencePersonId(entry.value, entry.currentUserId)).toBe(entry.personId)
  })
})
