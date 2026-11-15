import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import { isPlaceholderOrRoleEmail } from './personEmail'
import { personDuplicateSuggestions, sharedEmailDuplicates } from './personDuplicateSuggestions'
import type { PersonRecord } from './types'

function person(id: string, firstName: string, lastName: string, emails: string[] = []): PersonRecord {
  return recordWithDefaults('person', {
    id,
    firstName,
    lastName,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...(emails.length > 0 ? { emails, primaryEmail: emails[0] } : {}),
  })
}

describe('personDuplicateSuggestions (migration: suggestions by email, never auto-merges)', () => {
  it('leaves people without email alone when nothing points at a duplicate', () => {
    expect(personDuplicateSuggestions([person('person_a', 'Casey', 'Morgan'), person('person_b', 'Taylor', '')])).toEqual([])
  })

  it('suggests Gmail addresses that reach the same mailbox (dots, +tags, googlemail)', () => {
    expect(personDuplicateSuggestions([
      person('person_a', 'Casey', 'Morgan', ['casey.morgan@gmail.com']),
      person('person_b', 'C', 'Morgan', ['caseymorgan+work@googlemail.com']),
      person('person_c', 'Taylor', '', ['taylor@example.com']),
    ])).toEqual([
      { reason: 'same-mailbox', key: 'caseymorgan@gmail.com', personIds: ['person_a', 'person_b'] },
    ])
  })

  it('suggests an emailless person whose name matches exactly one person with an email', () => {
    expect(personDuplicateSuggestions([
      person('person_old', 'Casey', 'Morgan'),
      person('person_e_abcdefghijklmnop', 'casey', 'MORGAN', ['casey.morgan@example.com']),
    ])).toEqual([
      { reason: 'same-name-without-email', key: 'casey morgan', personIds: ['person_e_abcdefghijklmnop', 'person_old'] },
    ])
  })

  it('does not guess when the name matches several people with an email', () => {
    expect(personDuplicateSuggestions([
      person('person_old', 'Casey', 'Morgan'),
      person('person_x', 'Casey', 'Morgan', ['casey@one.example.com']),
      person('person_y', 'Casey', 'Morgan', ['casey@two.example.com']),
    ])).toEqual([])
  })

  it('suggests one address on several people instead of merging them (FR69)', () => {
    expect(personDuplicateSuggestions([
      person('person_a', 'Casey', 'Morgan', ['casey@example.com']),
      person('person_b', 'Casey', 'Morgan', ['Casey@Example.com']),
    ])).toEqual([
      { reason: 'same-email', key: 'casey@example.com', personIds: ['person_a', 'person_b'] },
    ])
  })

  it('never suggests people who share only a placeholder or role address (FR70)', () => {
    expect(personDuplicateSuggestions([
      person('person_pa_alice', 'Alice', 'Ng', ['alice@example.com', 'team@example.com']),
      person('person_pa_bob', 'Bob', 'Ray', ['bob@example.com', 'Team@example.com']),
      person('person_pa_n1', 'Placeholder', 'One', ['none@example.com']),
      person('person_pa_n2', 'Placeholder', 'Two', ['none@example.com']),
      person('person_pa_n3', 'Placeholder', 'Three', ['NONE@example.com']),
      person('person_pa_q1', 'Quinn', '', ['noreply+one@gmail.com']),
      person('person_pa_q2', 'Quill', '', ['no.reply@gmail.com', 'noreply@gmail.com']),
    ])).toEqual([])
  })

  it('lists the other holders of a real address for the person panel, never of a placeholder one', () => {
    const holders: Record<string, string[] | null> = {
      'casey@example.com': ['person_casey', 'person_cy'],
      'team@example.com': ['person_casey', 'person_ann'],
      'gone@example.com': null,
    }
    expect(sharedEmailDuplicates('person_casey', ['casey@example.com', 'team@example.com', 'gone@example.com'], (email) => holders[email] ?? [])).toEqual([
      { email: 'casey@example.com', personIds: ['person_cy'] },
    ])
  })

  it('treats placeholder and role mailboxes as such in any case and with a +tag', () => {
    for (const email of ['none@example.com', 'NONE@Example.COM', 'noreply@x.org', 'no-reply@x.org', 'team@acme.com', 'Team+ops@acme.com', 'info@acme.com']) {
      expect(isPlaceholderOrRoleEmail(email), email).toBe(true)
    }
    for (const email of ['alice@example.com', 'teamwork@acme.com', 'nonexistent@x.org', '', 'not an email']) {
      expect(isPlaceholderOrRoleEmail(email), email).toBe(false)
    }
  })
})
