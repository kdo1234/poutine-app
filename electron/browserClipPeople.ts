import { isReferenceIdOf } from '../src/domain/referenceDraft'
import type { PersonCandidateRow, PersonNameMatches } from '../src/services/readModel/personIndex'
import { errorMessage } from '../src/domain/errors.ts'
import { objectPickerSizes } from '../src/domain/objectPickerSizes'

/**
 * The browser clipper's people (KIND-3, READ-1): the popup's owner picker searches through the
 * clip server, which answers from the device index's bounded person queries (never a scan of
 * the vault's `person/` files), and a clip's owner must be the id of a person that exists.
 */

/** What the clip server asks the device index (the read-model ops `personNameMatches`, `personCandidatesByIds`). */
export type ClipPeopleReader = {
  nameMatches(vaultId: string, query: string): Promise<PersonNameMatches>
  byIds(vaultId: string, ids: readonly string[]): Promise<PersonCandidateRow[]>
}

export type ClipPerson = { id: string; label: string }

/** The owner was not a person id from the list. The clip server keeps this sentence on `message` (UI-4). */
export class ClipOwnerRefused extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'ClipOwnerRefused'
  }
}

/** Longer queries are cut (the index's name lookups are bounded the same way). */
const clipPeopleQueryMaxLength = 100

function clipPersonLabel(person: Pick<PersonCandidateRow, 'id' | 'firstName' | 'lastName' | 'emails'>) {
  return [person.firstName, person.lastName].map((part) => part.trim()).filter(Boolean).join(' ') || person.emails[0] || person.id
}

/** The people whose name matches `query`, best step first, at most `objectPickerSizes.clipPeople`. */
export async function searchClipPeople(reader: ClipPeopleReader, vaultId: string, query: string): Promise<ClipPerson[]> {
  const text = query.trim().slice(0, clipPeopleQueryMaxLength)
  if (!text) return []
  const matches = await reader.nameMatches(vaultId, text)
  const seen = new Set<string>()
  const people: ClipPerson[] = []
  for (const row of [...matches.name, ...matches.firstName, ...matches.prefix, ...matches.fuzzy]) {
    if (row.archived || seen.has(row.id)) continue
    seen.add(row.id)
    people.push({ id: row.id, label: clipPersonLabel(row) })
    if (people.length >= objectPickerSizes.clipPeople) break
  }
  return people
}

/** The person `id` names, or null when no such person exists. */
export async function clipPersonById(reader: ClipPeopleReader, vaultId: string, id: string): Promise<ClipPerson | null> {
  if (!isReferenceIdOf(id, 'person')) return null
  const row = (await reader.byIds(vaultId, [id])).find((candidate) => candidate.id === id)
  return row ? { id: row.id, label: clipPersonLabel(row) } : null
}

/**
 * The clip's owner id, checked: '' (no owner) passes; anything else must be the id of an existing
 * person, never a typed name or a prefix of one. When the index can't answer the check fails
 * closed (READ-2): the clip is refused, never saved with an unchecked owner.
 */
export async function checkedClipOwnerId(reader: ClipPeopleReader, vaultId: string, ownerId: unknown): Promise<string> {
  const id = typeof ownerId === 'string' ? ownerId.trim() : ''
  if (!id) return ''
  if (!isReferenceIdOf(id, 'person')) throw new ClipOwnerRefused(`The task owner must be a person picked from the list, not "${id.slice(0, 80)}"; nothing was clipped.`)
  let person: ClipPerson | null
  try {
    person = await clipPersonById(reader, vaultId, id)
  } catch (error) {
    throw new ClipOwnerRefused(`Poutine could not check the task owner (${errorMessage(error)}); nothing was clipped.`, { cause: error })
  }
  if (!person) throw new ClipOwnerRefused(`The task owner ${id} is not a person in this vault; nothing was clipped.`)
  return person.id
}
