import { describe, expect, it } from 'vitest'
import {
  applyPeopleDirectoryFields,
  detachPeopleDirectory,
  mapPeopleDirectoryResponse,
  markPeopleDirectoryNotFound,
  parseDirectoryPath,
  personManagedFields,
  readDirectoryPath,
} from './peopleDirectoryMapping'
import type { PersonRecord } from './types'

describe('directory path syntax', () => {
  const body = {
    data: {
      people: [
        { name: { given: 'Casey', family: 'Morgan' }, 'job.title': 'Engineer', phones: [{ value: '+1 555 0100' }, { value: '+1 555 0101' }], id: 42 },
      ],
    },
  }

  it('reads dotted keys, indexes, quoted keys and a leading $', () => {
    expect(readDirectoryPath(body, 'data.people[0].name.given')).toEqual(['Casey'])
    expect(readDirectoryPath(body, '$.data.people[0].name.family')).toEqual(['Morgan'])
    expect(readDirectoryPath(body, 'data.people[0]["job.title"]')).toEqual(['Engineer'])
    expect(readDirectoryPath(body, 'data.people[0].id')).toEqual([42])
  })

  it('collects every element with [*]', () => {
    expect(readDirectoryPath(body, 'data.people[0].phones[*].value')).toEqual(['+1 555 0100', '+1 555 0101'])
  })

  it('returns nothing for a missing path, an out-of-range index or a scalar walked into', () => {
    expect(readDirectoryPath(body, 'data.nope.deeper')).toEqual([])
    expect(readDirectoryPath(body, 'data.people[5].name')).toEqual([])
    expect(readDirectoryPath(body, 'data.people[0].name.given.first')).toEqual([])
  })

  it('refuses malformed paths instead of guessing', () => {
    expect(parseDirectoryPath('data..people')).toBeNull()
    expect(parseDirectoryPath('data[abc]')).toBeNull()
    expect(parseDirectoryPath('data["open')).toBeNull()
    expect(parseDirectoryPath('')).toEqual([])
  })

  it('tries alternatives separated by | in order', () => {
    expect(readDirectoryPath(body, 'data.people[0].nickname | data.people[0].name.given')).toEqual(['Casey'])
  })
})

describe('mapPeopleDirectoryResponse', () => {
  it('maps a typical response through a root', () => {
    const result = mapPeopleDirectoryResponse(
      { results: [{ first: 'Casey', last: 'Morgan', title: 'Engineer', org: 'Example Co', phone: '+1 555 0100', photo: 'https://img.example.com/c.png', uid: 'u-1' }] },
      { root: 'results[0]', firstName: 'first', lastName: 'last', jobTitle: 'title', organization: 'org', phone: 'phone', photoUrl: 'photo', externalId: 'uid' },
    )
    expect(result).toEqual({
      found: true,
      fields: {
        firstName: 'Casey',
        lastName: 'Morgan',
        jobTitle: 'Engineer',
        organization: 'Example Co',
        phones: ['+1 555 0100'],
        photoUrl: 'https://img.example.com/c.png',
        externalId: 'u-1',
      },
      errors: [],
    })
  })

  it('splits a full name when first/last are not mapped, and first/last win over name', () => {
    expect(mapPeopleDirectoryResponse({ displayName: '  Casey  Ann Morgan ' }, { name: 'displayName' }).fields)
      .toEqual({ firstName: 'Casey', lastName: 'Ann Morgan' })
    expect(mapPeopleDirectoryResponse({ displayName: 'Casey Morgan', given: 'Riley' }, { name: 'displayName', firstName: 'given' }).fields)
      .toEqual({ firstName: 'Riley', lastName: 'Morgan' })
  })

  it('takes the first element of a top-level array and turns numbers into text', () => {
    expect(mapPeopleDirectoryResponse([{ id: 7, name: 'Taylor' }], { externalId: 'id', name: 'name' }))
      .toEqual({ found: true, fields: { firstName: 'Taylor', externalId: '7' }, errors: [] })
  })

  it('treats an empty array, an empty object, null and a missing root as "no match"', () => {
    expect(mapPeopleDirectoryResponse([], { name: 'name' }).found).toBe(false)
    expect(mapPeopleDirectoryResponse({}, { name: 'name' }).found).toBe(false)
    expect(mapPeopleDirectoryResponse(null, { name: 'name' }).found).toBe(false)
    expect(mapPeopleDirectoryResponse({ results: [] }, { root: 'results[0]', name: 'name' }).found).toBe(false)
  })

  it('reports no match when nothing mapped has a value', () => {
    expect(mapPeopleDirectoryResponse({ unrelated: true }, { name: 'name' })).toEqual({ found: false, fields: {}, errors: [] })
  })

  it('ignores objects/booleans where text is expected, drops non-http photo URLs, and reports bad paths', () => {
    const result = mapPeopleDirectoryResponse(
      { name: { nested: 'x' }, org: true, photo: 'javascript:alert(1)', title: '  ' },
      { name: 'name', organization: 'org', photoUrl: 'photo', jobTitle: 'title', externalId: 'a..b' },
    )
    expect(result).toEqual({ found: false, fields: {}, errors: ['Mapping for externalId has an invalid path: a..b'] })
  })

  it('caps very long values', () => {
    const result = mapPeopleDirectoryResponse({ org: 'x'.repeat(5000) }, { organization: 'org' })
    expect(result.fields.organization).toHaveLength(500)
  })
})

describe('applying a lookup to a person', () => {
  const base: PersonRecord = {
    id: 'person_e_abcdefghijklmnop',
    firstName: 'casey',
    lastName: '',
    favorite: true,
    pinned: true,
    archived: false,
    emails: ['casey.morgan@example.com'],
    primaryEmail: 'casey.morgan@example.com',
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
  }
  const now = '2026-09-27T10:00:00.000Z'

  it('writes the mapped fields with [external] rest provenance and leaves local fields alone', () => {
    const { person, changed } = applyPeopleDirectoryFields(base, {
      firstName: 'Casey', lastName: 'Morgan', jobTitle: 'Engineer', phones: ['+1 555 0100'], externalId: 'u-1', photoUrl: 'https://img.example.com/c.png',
    }, now)
    expect(changed).toBe(true)
    expect(person).toEqual({
      ...base,
      firstName: 'Casey',
      lastName: 'Morgan',
      jobTitle: 'Engineer',
      phones: ['+1 555 0100'],
      updatedAt: now,
      external: {
        source: 'rest',
        externalId: 'u-1',
        fetchedAt: now,
        managedFields: ['firstName', 'lastName', 'jobTitle', 'phones'],
        photoUrl: 'https://img.example.com/c.png',
      },
    })
    expect(personManagedFields(person)).toEqual(new Set(['firstName', 'lastName', 'jobTitle', 'phones']))
  })

  it('keeps the directory origin for the source badge', () => {
    const { person } = applyPeopleDirectoryFields(base, { firstName: 'Casey' }, now, 'https://directory.example.com')
    expect(person.external?.origin).toBe('https://directory.example.com')
  })

  it('does not rewrite the file when nothing changed (no churn across devices)', () => {
    const first = applyPeopleDirectoryFields(base, { firstName: 'Casey', lastName: 'Morgan', externalId: 'u-1' }, now).person
    const second = applyPeopleDirectoryFields(first, { firstName: 'Casey', lastName: 'Morgan', externalId: 'u-1' }, '2026-09-28T10:00:00.000Z')
    expect(second.changed).toBe(false)
    expect(second.person).toBe(first)
  })

  it('keeps unknown [external] keys and a field the source stopped sending becomes local', () => {
    const first = applyPeopleDirectoryFields({ ...base, external: { source: 'rest', futureKey: 'kept' } }, { firstName: 'Casey', organization: 'Example Co' }, now).person
    const second = applyPeopleDirectoryFields(first, { firstName: 'Casey' }, '2026-09-28T10:00:00.000Z').person
    expect(second.organization).toBe('Example Co')
    expect(second.external).toMatchObject({ futureKey: 'kept', managedFields: ['firstName'] })
    expect(personManagedFields(second).has('organization')).toBe(false)
  })

  it('a later "no match" makes the fields editable again and keeps their values', () => {
    const managed = applyPeopleDirectoryFields(base, { firstName: 'Casey', lastName: 'Morgan' }, now).person
    const { person, changed } = markPeopleDirectoryNotFound(managed, '2026-09-28T10:00:00.000Z')
    expect(changed).toBe(true)
    expect(person.firstName).toBe('Casey')
    expect(person.external).toMatchObject({ source: 'rest', upstreamDeleted: true, managedFields: [] })
    expect(personManagedFields(person).size).toBe(0)
    expect(markPeopleDirectoryNotFound(base, now)).toEqual({ person: base, changed: false })
  })

  it('detach removes the provenance table', () => {
    const managed = applyPeopleDirectoryFields(base, { firstName: 'Casey' }, now).person
    const { person } = detachPeopleDirectory(managed, '2026-09-28T10:00:00.000Z')
    expect(person.external).toBeUndefined()
    expect(person.firstName).toBe('Casey')
  })

  it('detach keeps the tracker mirror\'s accounts (not directory provenance)', () => {
    const managed = applyPeopleDirectoryFields({ ...base, external: { trackerAccounts: ['jira-a:1'] } }, { firstName: 'Casey' }, now).person
    expect(managed.external?.trackerAccounts).toEqual(['jira-a:1'])
    expect(detachPeopleDirectory(managed, '2026-09-28T10:00:00.000Z').person.external).toEqual({ trackerAccounts: ['jira-a:1'] })
  })

  it('never lets the directory blank the first name', () => {
    const { person } = applyPeopleDirectoryFields(base, { lastName: 'Morgan' }, now)
    expect(person.firstName).toBe('casey')
    expect(person.external?.managedFields).toEqual(['lastName'])
  })
})
