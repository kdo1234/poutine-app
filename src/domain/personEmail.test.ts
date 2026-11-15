import { describe, expect, it } from 'vitest'
import contract from '../../shared/contracts/person/email-normalization.json' with { type: 'json' }
import { mailboxKey, normalizeEmail, normalizeEmailList } from './personEmail'

// TS half of shared/contracts/person/email-normalization.json; the Swift sync
// core asserts the same cases (PersonIdentityContractTests.swift).
describe('email normalization contract (shared/contracts/person)', () => {
  it.each(contract.cases.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
    expect(normalizeEmail(entry.input)).toBe(entry.email ?? '')
    expect(mailboxKey(entry.input)).toBe(entry.mailboxKey ?? '')
  })

  it('normalizes, dedupes and drops invalid entries while keeping first-seen order', () => {
    expect(normalizeEmailList(['B@x.com', 'a@x.com', 'b@X.com', 'nope', ''])).toEqual(['b@x.com', 'a@x.com'])
  })
})
