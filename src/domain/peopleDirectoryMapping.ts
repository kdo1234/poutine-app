// People directory response mapping + person patch (PHASES-1-9-PLAN.md H2,
// people-email-keyed.md §2.2/§2.5).
//
// Path syntax (small on purpose): `a.b.c`, `a[0].b`, `a[*].b` (every element),
// `["key.with dots"]`, an optional leading `$`/`$.`, and alternatives
// `a.b | c.d` (the first that has a value wins). An empty path is the root.
//
// The mapped fields are written with flat `[external]` provenance
// (source = "rest", fetchedAt, externalId, managedFields); managed fields are
// read-only in the UI. Local fields (favorite, pinned, archived, emails,
// merged ids, anything unknown) are never touched, and a lookup that changes
// nothing writes nothing — N devices entering the same email must not churn git.
import { deepEqual } from './deepEqual'
import type { PersonExternalProvenance, PersonRecord } from './types'
import type { PeopleDirectoryMapping } from './peopleDirectoryConfig'
import { isRecord, isUnknownArray } from './unknownText'
import { compareCodePoints } from './compareCodePoints'

export type DirectoryPathSegment = { key: string } | { index: number } | { all: true }

export type PeopleDirectoryFields = {
  firstName?: string
  lastName?: string
  jobTitle?: string
  organization?: string
  phones?: string[]
  photoUrl?: string
  externalId?: string
}

export type PeopleDirectoryMappingResult = {
  /** False when the answer holds no mapped value (the directory has no such person). */
  found: boolean
  fields: PeopleDirectoryFields
  /** Mapping problems (invalid paths) — shown next to "Test Lookup". */
  errors: string[]
}

/** Person fields a directory may own. */
const peopleDirectoryManagedKeys = ['firstName', 'lastName', 'jobTitle', 'organization', 'phones'] as const

const peopleDirectorySource = 'rest'

const maxValueLength = 500
const maxPhones = 10

/** Parses one path (no `|` alternatives); null when malformed. */
export function parseDirectoryPath(path: string): DirectoryPathSegment[] | null {
  let rest = path.trim()
  if (rest.startsWith('$')) rest = rest.slice(1)
  const segments: DirectoryPathSegment[] = []
  let expectKey = false
  if (rest.startsWith('.')) {
    rest = rest.slice(1)
    expectKey = true
  }
  while (rest.length > 0) {
    if (rest.startsWith('[')) {
      const quoted = /^\[\s*(["'])((?:(?!\1).)*)\1\s*\]/u.exec(rest)
      const bracket = quoted ?? /^\[\s*(\d+|\*)\s*\]/u.exec(rest)
      if (!bracket) return null
      if (quoted) segments.push({ key: quoted[2] ?? '' })
      else if (bracket[1] === '*') segments.push({ all: true })
      else segments.push({ index: Number(bracket[1]) })
      rest = rest.slice(bracket[0].length)
      expectKey = false
    } else if (rest.startsWith('.')) {
      if (expectKey || segments.length === 0) return null
      rest = rest.slice(1)
      expectKey = true
      if (!rest || rest.startsWith('.')) return null
    } else {
      const key = /^[^.[\]]+/u.exec(rest)
      if (!key) return null
      if (!expectKey && segments.length > 0) return null
      segments.push({ key: key[0].trim() })
      rest = rest.slice(key[0].length)
      expectKey = false
    }
  }
  return expectKey ? null : segments
}

function evaluate(body: unknown, segments: readonly DirectoryPathSegment[]): unknown[] {
  let values: unknown[] = [body]
  for (const segment of segments) {
    values = values.flatMap((value): unknown[] => {
      if ('key' in segment) return isRecord(value) && Object.hasOwn(value, segment.key) ? [value[segment.key]] : []
      if (!isUnknownArray(value)) return []
      if ('all' in segment) return value
      const item = value[segment.index]
      return segment.index < value.length && item !== undefined ? [item] : []
    })
  }
  return values.filter((value) => value !== undefined && value !== null)
}

function hasText(values: readonly unknown[]): boolean {
  return values.some((value): boolean => (typeof value === 'string' && value.trim() !== '') || (typeof value === 'number' && Number.isFinite(value))
    || (Array.isArray(value) && hasText(value)) || isRecord(value))
}

/** Values at `expression` (alternatives tried in order); [] when none. */
export function readDirectoryPath(body: unknown, expression: string): unknown[] {
  for (const alternative of expression.split('|')) {
    const segments = parseDirectoryPath(alternative)
    if (!segments) continue
    const values = evaluate(body, segments)
    if (hasText(values)) return values
  }
  return []
}

function texts(values: readonly unknown[]): string[] {
  const output: string[] = []
  for (const value of values.flatMap((item) => isUnknownArray(item) ? item : [item])) {
    const text = typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
    if (text) output.push(text.slice(0, maxValueLength))
  }
  return output
}

function splitFullName(value: string) {
  const parts = value.trim().split(/\s+/u).filter(Boolean)
  return { firstName: parts[0] ?? '', lastName: parts.slice(1).join(' ') }
}

/** Maps a directory JSON answer to person fields. */
export function mapPeopleDirectoryResponse(body: unknown, mapping: PeopleDirectoryMapping): PeopleDirectoryMappingResult {
  const errors: string[] = []
  for (const [key, expression] of Object.entries(mapping)) {
    if (expression && expression.split('|').some((alternative) => parseDirectoryPath(alternative) === null)) {
      errors.push(`Mapping for ${key} has an invalid path: ${expression}`)
    }
  }
  let record: unknown = body
  if (mapping.root) record = readDirectoryPath(body, mapping.root)[0]
  if (Array.isArray(record)) record = record[0]
  if (!isRecord(record) && !Array.isArray(record)) return { found: false, fields: {}, errors }

  const first = (key: keyof PeopleDirectoryMapping) => {
    const expression = mapping[key]
    return expression ? texts(readDirectoryPath(record, expression))[0] ?? '' : ''
  }
  const fields: PeopleDirectoryFields = {}
  const fullName = splitFullName(first('name'))
  const firstName = first('firstName') || fullName.firstName
  const lastName = first('lastName') || fullName.lastName
  if (firstName) fields.firstName = firstName
  if (lastName) fields.lastName = lastName
  const jobTitle = first('jobTitle')
  if (jobTitle) fields.jobTitle = jobTitle
  const organization = first('organization')
  if (organization) fields.organization = organization
  const phones = mapping.phone ? [...new Set(texts(readDirectoryPath(record, mapping.phone)))].slice(0, maxPhones) : []
  if (phones.length > 0) fields.phones = phones
  const photoUrl = first('photoUrl')
  if (/^https?:\/\//iu.test(photoUrl)) fields.photoUrl = photoUrl
  const externalId = first('externalId')
  if (externalId) fields.externalId = externalId
  return { found: Object.keys(fields).length > 0, fields, errors }
}

/** Fields the person's directory source currently owns (read-only in the UI). */
export function personManagedFields(person: Pick<PersonRecord, 'external'> | undefined): Set<string> {
  const external = person?.external
  if (!external?.source || external.upstreamDeleted === true) return new Set()
  return new Set(Array.isArray(external.managedFields) ? external.managedFields.map(String) : [])
}

function withoutFetchedAt(external: PersonExternalProvenance | undefined) {
  if (!external) return null
  const { fetchedAt: _fetchedAt, ...rest } = external
  return Object.fromEntries(Object.entries(rest).sort(([a], [b]) => compareCodePoints(a, b)))
}

/** Applies a successful lookup. `changed: false` returns the same object.
 *  `origin` (the directory's) is kept for the source badge. */
export function applyPeopleDirectoryFields(person: PersonRecord, fields: PeopleDirectoryFields, now: string, origin?: string): { person: PersonRecord; changed: boolean } {
  const next: PersonRecord = { ...person }
  const managedFields: string[] = []
  for (const key of peopleDirectoryManagedKeys) {
    if (key === 'phones') {
      if (fields.phones && fields.phones.length > 0) {
        next.phones = [...fields.phones]
        managedFields.push(key)
      }
    } else if (fields[key]) {
      next[key] = fields[key]
      managedFields.push(key)
    }
  }
  const external: PersonExternalProvenance = { ...person.external, source: peopleDirectorySource, fetchedAt: now, managedFields }
  delete external.upstreamDeleted
  if (fields.externalId) external.externalId = fields.externalId
  else delete external.externalId
  if (fields.photoUrl) external.photoUrl = fields.photoUrl
  else delete external.photoUrl
  if (origin) external.origin = origin
  const changed = peopleDirectoryManagedKeys.some((key) => !deepEqual(person[key] ?? null, next[key] ?? null))
    || !deepEqual(withoutFetchedAt(person.external) ?? null, withoutFetchedAt(external) ?? null)
  if (!changed) return { person, changed: false }
  return { person: { ...next, external, updatedAt: now }, changed: true }
}

/** The directory no longer knows this address: its fields become local and
 *  editable (values kept), like an upstream delete (report §2.5). */
export function markPeopleDirectoryNotFound(person: PersonRecord, now: string): { person: PersonRecord; changed: boolean } {
  const external = person.external
  if (external?.source !== peopleDirectorySource) return { person, changed: false }
  if (external.upstreamDeleted === true && personManagedFields(person).size === 0) return { person, changed: false }
  return {
    person: { ...person, external: { ...external, managedFields: [], upstreamDeleted: true, fetchedAt: now }, updatedAt: now },
    changed: true,
  }
}

/** "Detach": drops the provenance table; every field becomes local. The
 *  tracker mirror's `trackerAccounts` (J2) are not directory provenance and
 *  stay. */
export function detachPeopleDirectory(person: PersonRecord, now: string): { person: PersonRecord; changed: boolean } {
  if (!person.external || Object.keys(person.external).every((key) => key === 'trackerAccounts')) return { person, changed: false }
  const { external, ...rest } = person
  const trackerAccounts = external.trackerAccounts
  return { person: { ...rest, ...(Array.isArray(trackerAccounts) && trackerAccounts.length > 0 ? { external: { trackerAccounts } } : {}), updatedAt: now }, changed: true }
}
