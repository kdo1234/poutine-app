import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import { personContactPatch, personWithPrimaryEmail } from './personContactEdit'
import type { PersonRecord } from './types'

const now = '2026-09-27T10:00:00.000Z'
const person: PersonRecord = recordWithDefaults('person', {
  id: 'person_k3v9q2m7',
  firstName: 'Casey',
  lastName: 'Morgan',
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
})

describe('personWithPrimaryEmail', () => {
  it('adds a first email as primary', () => {
    expect(personWithPrimaryEmail(person, ' Casey.Morgan@Example.com ', now)).toEqual({
      ok: true,
      changed: true,
      email: 'casey.morgan@example.com',
      person: { ...person, emails: ['casey.morgan@example.com'], primaryEmail: 'casey.morgan@example.com', updatedAt: now },
    })
  })

  it('replaces the old primary and keeps the other addresses', () => {
    const withTwo = { ...person, emails: ['old@example.com', 'alt@example.com'], primaryEmail: 'old@example.com' }
    const result = personWithPrimaryEmail(withTwo, 'new@example.com', now)
    expect(result.ok && result.person).toMatchObject({ emails: ['new@example.com', 'alt@example.com'], primaryEmail: 'new@example.com' })
  })

  it('promotes an address the person already has without duplicating it', () => {
    const withTwo = { ...person, emails: ['old@example.com', 'alt@example.com'], primaryEmail: 'old@example.com' }
    const result = personWithPrimaryEmail(withTwo, 'ALT@example.com', now)
    expect(result.ok && result.person).toMatchObject({ emails: ['alt@example.com'], primaryEmail: 'alt@example.com' })
  })

  it('clearing removes the primary and falls back to the next address (or none)', () => {
    const withTwo = { ...person, emails: ['old@example.com', 'alt@example.com'], primaryEmail: 'old@example.com' }
    const cleared = personWithPrimaryEmail(withTwo, '  ', now)
    expect(cleared.ok && cleared.person).toMatchObject({ emails: ['alt@example.com'], primaryEmail: 'alt@example.com' })
    const single = personWithPrimaryEmail({ ...person, emails: ['old@example.com'], primaryEmail: 'old@example.com' }, '', now)
    expect(single.ok && single.person.emails).toBeUndefined()
    expect(single.ok && single.person.primaryEmail).toBeUndefined()
  })

  it('refuses an invalid address and reports an unchanged one', () => {
    expect(personWithPrimaryEmail(person, 'casey@', now)).toEqual({ ok: false })
    const withEmail = { ...person, emails: ['casey@example.com'], primaryEmail: 'casey@example.com' }
    expect(personWithPrimaryEmail(withEmail, 'Casey@Example.com', now)).toEqual({ ok: true, changed: false, email: 'casey@example.com', person: withEmail })
  })
})

describe('personContactPatch', () => {
  it('+1 555 0100;ext=5 is one phone; a comma splits', () => {
    const result = personContactPatch(person, { phones: '+1 555 0100;ext=5, +1 555 0101' }, now)
    expect(result?.person.phones).toEqual(['+1 555 0100;ext=5', '+1 555 0101'])
  })

  it('edits organization, title and phones', () => {
    const result = personContactPatch(person, { organization: ' Example Co ', jobTitle: 'Engineer', phones: '+1 555 0100, +1 555 0101' }, now)
    expect(result).toEqual({
      changed: true,
      person: { ...person, organization: 'Example Co', jobTitle: 'Engineer', phones: ['+1 555 0100', '+1 555 0101'], updatedAt: now },
    })
  })

  it('clears a field and reports no change when nothing differs', () => {
    const full = { ...person, organization: 'Example Co' }
    const cleared = personContactPatch(full, { organization: '' }, now)
    expect(cleared.changed && 'organization' in cleared.person).toBe(false)
    expect(personContactPatch(full, { organization: 'Example Co' }, now)).toEqual({ changed: false, person: full })
  })

  it('never overwrites a field the directory manages', () => {
    const managed: PersonRecord = { ...person, organization: 'Example Co', external: { source: 'rest', managedFields: ['organization'] } }
    expect(personContactPatch(managed, { organization: 'Other Co' }, now)).toEqual({ changed: false, person: managed })
  })
})
