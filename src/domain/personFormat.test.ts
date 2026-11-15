import { describe, expect, it } from 'vitest'
import { normalizeWorkspaceObject, objectSchemas } from './objectSchemas'
import { parseWorkspaceObject, parseWorkspaceObjectForKind, serializeWorkspaceObject, workspaceObjectFormatFromText } from './objectYaml'
import type { PersonRecord } from './types'

const base: PersonRecord = {
  id: 'person_e_hamzehcbg6r4c754',
  firstName: 'Alex',
  lastName: 'Kim',
  favorite: false,
  pinned: false,
  archived: false,
  createdAt: '2026-09-25T10:00:00.000Z',
  updatedAt: '2026-09-25T10:00:00.000Z',
}

describe('person format and contact fields (people-email-keyed.md §2.2, §4)', () => {
  it('writes a person without contact fields as poutine.person.v1 with none of them', () => {
    const text = serializeWorkspaceObject('person', base, { preserveUnknownFrom: null })
    expect(workspaceObjectFormatFromText(text)).toBe('poutine.person.v1')
    expect(text).not.toMatch(/emails|primaryEmail|mergedIds|\[external\]/)
  })

  it('writes the email-keyed fields into the same poutine.person.v1 format', () => {
    const person: PersonRecord = { ...base, emails: ['Alex.Kim@Example.com'], organization: 'Acme', jobTitle: 'Engineer', phones: ['+15551234567'] }
    const text = serializeWorkspaceObject('person', person, { preserveUnknownFrom: null })
    expect(workspaceObjectFormatFromText(text)).toBe('poutine.person.v1')
    expect(text).toContain('emails = ["alex.kim@example.com"]')
    expect(text).toContain('primaryEmail = "alex.kim@example.com"')
    expect(text).toContain('organization = "Acme"')
    expect(text).toContain('jobTitle = "Engineer"')
  })

  it('round-trips emails, phones, mergedIds and the flat [external] provenance table', () => {
    const person: PersonRecord = {
      ...base,
      emails: ['alex.kim@example.com', 'alex@kim.dev'],
      primaryEmail: 'alex.kim@example.com',
      phones: ['+15551234567'],
      organization: 'Acme',
      jobTitle: 'Engineer',
      mergedIds: ['person_alex_kim'],
      external: {
        source: 'rest',
        externalId: 'emp-42',
        fetchedAt: '2026-09-25T09:59:00.000Z',
        managedFields: ['firstName', 'lastName', 'organization', 'jobTitle'],
      },
    }
    const text = serializeWorkspaceObject('person', person, { preserveUnknownFrom: null })
    expect(text).toMatch(/\n\[external\]\nsource = "rest"\n/)
    expect(text).not.toContain('[[')
    const parsed = parseWorkspaceObject(text) as PersonRecord
    expect(parsed).toEqual({ ...person })
    expect(parseWorkspaceObjectForKind(text, 'person')).toEqual(parsed)
    expect(serializeWorkspaceObject('person', parsed, { preserveUnknownFrom: null })).toBe(text)
  })

  it('reads poutine.person.v1 files with contact fields, and refuses any other person format', () => {
    const stamps = 'createdAt = 2026-09-25T10:00:00.000Z\nupdatedAt = 2026-09-25T10:00:00.000Z\n'
    const person = `format = "poutine.person.v1"\nid = "person_alex_kim"\n${stamps}firstName = "Alex"\nemails = ["alex@example.com"]\n`
    expect(parseWorkspaceObjectForKind(person, 'person')).toMatchObject({ id: 'person_alex_kim', emails: ['alex@example.com'], primaryEmail: 'alex@example.com' })
    // No second format (no compat): a "v2" file is not a person this build reads.
    expect(() => parseWorkspaceObjectForKind(person.replace('person.v1', 'person.v2'), 'person')).toThrow('Expected object format "poutine.person.v1", found "poutine.person.v2".')
  })

  it('normalizes emails and repairs primaryEmail ∈ emails on load and save, keeping values it cannot read', () => {
    const normalized = normalizeWorkspaceObject<PersonRecord>('person', {
      ...base,
      emails: ['B@Example.com', 'not-an-email', 'b@example.com'],
      primaryEmail: 'Primary@Example.com',
      mergedIds: ['person_old', 'person_old', 'not-a-person'],
    })
    expect(normalized.emails).toEqual(['primary@example.com', 'b@example.com', 'not-an-email'])
    expect(normalized.primaryEmail).toBe('primary@example.com')
    expect(normalized.mergedIds).toEqual(['person_old', 'not-a-person'])
    const withoutPrimary = normalizeWorkspaceObject<PersonRecord>('person', { ...base, emails: ['z@example.com', 'a@example.com'] })
    expect(withoutPrimary.primaryEmail).toBe('z@example.com')
  })

  it('carries schema-unknown keys (top level and inside [external]) when contact fields are added', () => {
    const raw = [
      'format = "poutine.person.v1"',
      'id = "person_alex_kim"',
      'createdAt = 2026-09-25T10:00:00.000Z',
      'updatedAt = 2026-09-25T10:00:00.000Z',
      'firstName = "Alex"',
      'nickname = "Al"',
      '',
    ].join('\n')
    const loaded = parseWorkspaceObject(raw) as PersonRecord
    const upgraded = serializeWorkspaceObject('person', { ...loaded, emails: ['alex@example.com'] }, { preserveUnknownFrom: raw })
    expect(upgraded).toContain('format = "poutine.person.v1"')
    expect(upgraded).toContain('nickname = "Al"')

    const withExternal = `${upgraded}\n[external]\nsource = "rest"\nfutureKey = "kept"\n`
    const reloaded = parseWorkspaceObject(withExternal) as PersonRecord
    const resaved = serializeWorkspaceObject('person', reloaded, { preserveUnknownFrom: withExternal })
    expect(resaved).toContain('futureKey = "kept"')
    expect(resaved).toContain('nickname = "Al"')
  })

  it('the JSON schema accepts only poutine.person.v1 and declares every contact field (and archived)', () => {
    expect(objectSchemas.person.format).toBe('poutine.person.v1')
    const keys = objectSchemas.person.fields.map((field) => field.key)
    expect(keys).toEqual(expect.arrayContaining(['archived', 'emails', 'primaryEmail', 'phones', 'organization', 'jobTitle', 'mergedIds', 'external']))
  })
})
