import { describe, expect, it } from 'vitest'
import contract from '../../shared/contracts/person/person-resolution.json' with { type: 'json' }
import { personDirectoryFromCandidates, resolvePersonReference, resolvedPersonId, type PersonCandidate } from './personResolver'

const people = contract.people as PersonCandidate[]

// TS half of shared/contracts/person/person-resolution.json; the iOS device index owner
// answers the same cases for the paper editor (DeviceIndexOwnerPeopleTests.swift).
describe('resolvePersonReference contract (shared/contracts/person)', () => {
  const directory = personDirectoryFromCandidates(people)
  it.each(contract.cases.map((entry) => [JSON.stringify(entry.query), entry] as const))('%s', (_name, entry) => {
    expect(resolvePersonReference(entry.query, { directory, currentUserId: contract.currentUserId })).toEqual(entry.expected)
  })

  it('never answers with a silent first match: the order of people does not change any answer', () => {
    const reversed = personDirectoryFromCandidates([...people].reverse())
    for (const entry of contract.cases) {
      expect(resolvePersonReference(entry.query, { directory: reversed, currentUserId: contract.currentUserId })).toEqual(entry.expected)
    }
  })

  it('resolvedPersonId returns an id only for a single resolved person', () => {
    expect(resolvedPersonId('alex smith', { directory, currentUserId: '' })).toBe('person_alex_smith')
    expect(resolvedPersonId('Alex', { directory, currentUserId: '' })).toBe('')
    expect(resolvedPersonId('me', { directory, currentUserId: '' })).toBe('')
  })
})

// Mutation-testing gaps (npm run test:mutation -- --only person). TypeScript-only edge
// cases around the shared contract: id shapes, the "(me)" and label suffixes, length
// thresholds, fuzzy distance and ties, and the list-backed directory.
describe('resolvePersonReference — edges', () => {
  const casey = (id: string, patch: Partial<PersonCandidate> = {}): PersonCandidate => ({ id, firstName: 'Casey', lastName: 'Morgan', ...patch })
  const directory = personDirectoryFromCandidates([
    casey('person_casey_1', { emails: ['casey@example.com'], createdAt: '2026-01-01T00:00:00.000Z' }),
    { id: 'person_jo', firstName: 'Jo', lastName: 'Park' },
    { id: 'person_bo', firstName: 'Bo', lastName: '' },
    { id: 'person_quinn', firstName: 'Quinn', lastName: 'Avery', mergedIds: ['person_quinn_old'] },
    { id: 'person_rowan', firstName: 'Rowan', lastName: 'Ellis', emails: ['r.ellis@example.com'] },
    { id: 'person_zed', firstName: 'Zed', lastName: 'Ivory', mergedIds: ['person_quinn_old'] },
  ])
  const resolve = (text: string, currentUserId?: string) => resolvePersonReference(text, { directory, currentUserId })

  it('matches ids only in their exact shape, bare or as a label suffix', () => {
    expect(resolve('person_jo')).toEqual({ status: 'resolved', id: 'person_jo', via: 'id' })
    expect(resolve('Jo Park (person_jo)')).toEqual({ status: 'resolved', id: 'person_jo', via: 'id' })
    expect(resolve('xperson_jo')).toEqual({ status: 'none' })
    expect(resolve('person_jo!')).toEqual({ status: 'none' })
    expect(resolve('(person_jo)')).toEqual({ status: 'none' })
    expect(resolve('Jo Park (person_jo) later')).toEqual({ status: 'none' })
    expect(resolve('person_missing')).toEqual({ status: 'none' })
  })

  it('redirects a merged-away id to the lowest survivor id', () => {
    expect(resolve('person_quinn_old')).toEqual({ status: 'resolved', id: 'person_quinn', via: 'redirect' })
    const higherFirst = personDirectoryFromCandidates([
      { id: 'person_zed', firstName: 'Zed', lastName: 'Kim', mergedIds: ['person_old'] },
      { id: 'person_ann', firstName: 'Ann', lastName: 'Kim', mergedIds: ['person_old'] },
    ])
    expect(resolvePersonReference('person_old', { directory: higherFirst })).toEqual({ status: 'resolved', id: 'person_ann', via: 'redirect' })
  })

  it('resolves "(me)" only for the current user\'s own name, and "me"/"I" only with a current user', () => {
    expect(resolve('Jo Park (me)', 'person_jo')).toEqual({ status: 'resolved', id: 'person_jo', via: 'me' })
    expect(resolve('jo  park   (ME)', 'person_jo')).toEqual({ status: 'resolved', id: 'person_jo', via: 'me' })
    expect(resolve('Bo Park (me)', 'person_jo')).toEqual({ status: 'none' })
    expect(resolve('Jo Park (me)')).toEqual({ status: 'none' })
    expect(resolve('Jo Park(me)', 'person_jo')).not.toEqual({ status: 'resolved', id: 'person_jo', via: 'me' })
    expect(resolve('Jo Park (me) later', 'person_jo')).toEqual({ status: 'none' })
    const emptyId = personDirectoryFromCandidates([])
    const blankUserId = {
      ...emptyId,
      byId: (id: string) => (id === '' ? { id: 'person_blankid', firstName: 'Alex', lastName: 'Kim' } : emptyId.byId(id)),
    }
    expect(resolvePersonReference('me', { directory: blankUserId })).toEqual({ status: 'none' })
    expect(resolvePersonReference('I', { directory: blankUserId })).toEqual({ status: 'none' })
    expect(resolve('I', 'person_jo')).toEqual({ status: 'resolved', id: 'person_jo', via: 'me' })
    expect(resolve('me')).toEqual({ status: 'none' })
    // "me" names a live person: a current user merged away follows the survivor, one that
    // no longer exists is nobody (never an id stored for a missing person).
    expect(resolve('me', 'person_quinn_old')).toEqual({ status: 'resolved', id: 'person_quinn', via: 'me' })
    expect(resolve('me', 'person_gone')).toEqual({ status: 'none' })
    expect(resolve('Quinn Avery (me)', 'person_quinn_old')).toEqual({ status: 'resolved', id: 'person_quinn', via: 'me' })
    expect(resolve('   ')).toEqual({ status: 'none' })
    expect(resolvePersonReference(undefined as unknown as string, { directory })).toEqual({ status: 'none' })
  })

  it('resolves an email to its holder, and an unknown address to nobody (never by name)', () => {
    expect(resolve('Casey@Example.com')).toEqual({ status: 'resolved', id: 'person_casey_1', via: 'email' })
    expect(resolve('nobody@example.com')).toEqual({ status: 'none' })
  })

  it('needs two characters for a prefix and three for a fuzzy match, and ignores text that folds to nothing', () => {
    expect(resolve('Q')).toEqual({ status: 'none' })
    expect(resolve('Qu')).toEqual({ status: 'resolved', id: 'person_quinn', via: 'prefix' })
    expect(resolve('Qx')).toEqual({ status: 'none' })
    expect(resolve('Bx')).toEqual({ status: 'none' })
    expect(resolve('Box')).toEqual({ status: 'resolved', id: 'person_bo', via: 'fuzzy' })
    expect(resolve('́́')).toEqual({ status: 'none' })
    const nameless = personDirectoryFromCandidates([{ id: 'person_blank', firstName: '', lastName: '' }])
    expect(resolvePersonReference('́́', { directory: nameless })).toEqual({ status: 'none' })
  })

  it('matches full names by their folded form and the first name alone, with no blank last name', () => {
    expect(resolve('  ROWAN   éllis ')).toEqual({ status: 'resolved', id: 'person_rowan', via: 'name' })
    expect(resolve('Bo')).toEqual({ status: 'resolved', id: 'person_bo', via: 'name' })
    expect(resolve('rowan')).toEqual({ status: 'resolved', id: 'person_rowan', via: 'first-name' })
    expect(resolve('Ellis')).toEqual({ status: 'resolved', id: 'person_rowan', via: 'prefix' })
  })

  it('allows one edit for short queries and two for longer ones, and matches email local parts', () => {
    expect(resolve('Rowxn')).toEqual({ status: 'resolved', id: 'person_rowan', via: 'fuzzy' })
    expect(resolve('Roxxn')).toEqual({ status: 'none' })
    expect(resolve('Rowan Elxxs')).toEqual({ status: 'resolved', id: 'person_rowan', via: 'fuzzy' })
    expect(resolve('r.elxis')).toEqual({ status: 'resolved', id: 'person_rowan', via: 'fuzzy' })
  })

  it('prefers the closest fuzzy match, breaks a tie with the one favorite, and otherwise reports the tie', () => {
    const tie = personDirectoryFromCandidates([
      { id: 'person_mara', firstName: 'Mara', lastName: '' },
      { id: 'person_mary', firstName: 'Mary', lastName: '' },
      { id: 'person_marta', firstName: 'Marta', lastName: '' },
    ])
    expect(resolvePersonReference('Marx', { directory: tie })).toEqual({ status: 'ambiguous', ids: ['person_mara', 'person_mary'], via: 'fuzzy' })
    expect(resolvePersonReference('Martx', { directory: tie })).toEqual({ status: 'resolved', id: 'person_marta', via: 'fuzzy' })
    const favored = personDirectoryFromCandidates([
      { id: 'person_mara', firstName: 'Mara', lastName: '', favorite: true },
      { id: 'person_mary', firstName: 'Mary', lastName: '' },
    ])
    expect(resolvePersonReference('Marx', { directory: favored })).toEqual({ status: 'resolved', id: 'person_mara', via: 'fuzzy' })
    const bothFavored = personDirectoryFromCandidates([
      { id: 'person_mary', firstName: 'Mary', lastName: '', favorite: true },
      { id: 'person_mara', firstName: 'Mara', lastName: '', favorite: true },
    ])
    expect(resolvePersonReference('Marx', { directory: bothFavored })).toEqual({ status: 'ambiguous', ids: ['person_mara', 'person_mary'], via: 'fuzzy' })
    const closer = personDirectoryFromCandidates([
      { id: 'person_mara', firstName: 'Mara', lastName: '', favorite: true },
      { id: 'person_marta', firstName: 'Marta', lastName: '' },
    ])
    expect(resolvePersonReference('martax', { directory: closer })).toEqual({ status: 'resolved', id: 'person_marta', via: 'fuzzy' })
  })

  it('counts a person listed twice by the directory once', () => {
    const doubled: PersonCandidate = { id: 'person_jo', firstName: 'Jo', lastName: 'Park' }
    const directoryWithDuplicates = { ...personDirectoryFromCandidates([doubled]), nameCandidates: () => [doubled, { ...doubled }] }
    expect(resolvePersonReference('Jo', { directory: directoryWithDuplicates })).toEqual({ status: 'resolved', id: 'person_jo', via: 'first-name' })
    const first = { id: 'person_jo', firstName: 'Jo', lastName: 'Park' }
    const renamed = { id: 'person_jo', firstName: 'Alexandra', lastName: 'Park' }
    const directoryKeepingFirst = { ...personDirectoryFromCandidates([first]), nameCandidates: () => [first, renamed] }
    expect(resolvePersonReference('Jo', { directory: directoryKeepingFirst })).toEqual({ status: 'resolved', id: 'person_jo', via: 'first-name' })
    expect(resolvePersonReference('Alexandra', { directory: directoryKeepingFirst })).toEqual({ status: 'none' })
  })
})
