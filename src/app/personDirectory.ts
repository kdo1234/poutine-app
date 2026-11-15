import { personEmails } from '../domain/personRecord'
import { candidateFullName, foldPersonText, resolvePersonReference, type PersonCandidate, type PersonDirectory } from '../domain/personResolver'
import type { PersonRecord } from '../domain/types'
import type { PersonSummary } from '../domain/kindTypes.generated'
import { readModelRead, readModelUnavailableMessage, readModelValue } from '../services/readModel/readFailures'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import type { ReadModelReader, ReadModelView } from '../services/readModel/client/types'
import type { PersonNameMatches } from '../services/readModel/personIndex'
import type { ReadModelOpArgs, ReadModelOpName, ReadModelOpResult } from '../services/readModel/client/ops'
import { logRuntimeError } from '../services/logger'

export type PersonDirectorySources = {
  /** Loaded person records (freshest; they override indexed rows of the same id). */
  personRecords: readonly PersonRecord[]
  /** The vault's read-model view (READ-7); the directory reads people from it, never
   *  from a vault scan. */
  readModel?: ReadModelView | null
  personSummaryForId?: (id: string) => PersonSummary | null
  /** Fallback name search when no read model is available. */
  listPersonSummaries?: (query: string) => PersonSummary[]
}

export type AppPersonDirectory = PersonDirectory & {
  /** True when another person folds to the same full name (labels then carry
   *  the email or id so they round-trip to the right person). */
  sharesNameWithAnother: (id: string) => boolean
  /** The shared READ-5 message while any question this directory asked could not be answered
   *  by the read model (each until it answers), else ''. */
  unavailableMessage: () => string
}

function personCandidateFromRecord(record: PersonRecord | PersonSummary): PersonCandidate {
  const withEmails = record as Partial<PersonRecord>
  return {
    id: record.id,
    firstName: record.firstName,
    lastName: record.lastName ?? '',
    emails: personEmails(withEmails),
    mergedIds: withEmails.mergedIds ?? [],
    favorite: record.favorite === true,
    archived: record.archived === true,
    createdAt: record.createdAt,
  }
}

/** Every person a `personNameMatches` answer names, each once (its steps can share people). */
export function personNameMatchRows(matches: PersonNameMatches): PersonCandidate[] {
  const seen = new Map<string, PersonCandidate>()
  for (const person of [...matches.name, ...matches.firstName, ...matches.prefix, ...matches.fuzzy]) {
    if (!seen.has(person.id)) seen.set(person.id, person)
  }
  return [...seen.values()]
}

/** The folded full name a same-name check compares (`personFullNameHolders` keys). */
function personFullNameKey(person: Pick<PersonCandidate, 'firstName' | 'lastName'>) {
  return foldPersonText(candidateFullName(person))
}

/** The read-model-backed PersonDirectory for this vault. Build it once per index/records
 *  change. Every name, id, redirect and email lookup is a bounded read-model query for
 *  that question (`personNameMatches`, `personCandidatesByIds`, `personRedirects`,
 *  `personIdsForEmail`, `personFullNameHolders`), never a read of the whole person table;
 *  loaded records only refresh the person they are (an unsaved edit is fresher than the
 *  index), they are never the search source. When the read model can't answer, lookups are
 *  empty and `unavailableMessage()` says so — never a scan of the loaded records, which are
 *  a capped page (READ-1, READ-5). */
export function makePersonDirectory(sources: PersonDirectorySources): AppPersonDirectory {
  const { personRecords, readModel, personSummaryForId, listPersonSummaries } = sources
  const recordsById = new Map(personRecords.map((record) => [record.id, personCandidateFromRecord(record)]))
  // The questions the read model could not answer (READ-5), each until it answers: one later
  // read that succeeds never hides an earlier one that failed. Still loading is not a failure.
  const failed = new Set<string>()
  const ask = <N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N>): ReadModelOpResult<N> | undefined => {
    const key = `${op}\u0000${JSON.stringify(args)}`
    if (!readModel) {
      failed.add(key)
      return undefined
    }
    const view = readModel
    const answer = (() => {
      try {
        return view.state(op, args)
      } catch (error) {
        logRuntimeError('index.person_directory_failed', error)
        return null
      }
    })()
    if (!answer || answer.status === 'error') failed.add(key)
    else failed.delete(key)
    return answer?.status === 'success' ? answer.data : undefined
  }
  const overlay = (person: PersonCandidate) => recordsById.get(person.id) ?? person
  const byId = (id: string): PersonCandidate | null => {
    const record = recordsById.get(id)
    if (record) return record
    if (readModel) {
      const rows = ask('personCandidatesByIds', { ids: [id] }) ?? []
      const indexed = rows.find((row) => row.id === id)
      if (indexed) return indexed
    }
    const summary = personSummaryForId?.(id)
    return summary ? personCandidateFromRecord(summary) : null
  }
  const nameCandidates = (queryHint: string): PersonCandidate[] => {
    if (!readModel) return (listPersonSummaries?.(queryHint) ?? []).map((summary) => recordsById.get(summary.id) ?? personCandidateFromRecord(summary))
    const matches = ask('personNameMatches', { query: queryHint }) ?? null
    return matches ? personNameMatchRows(matches).map(overlay) : []
  }
  return {
    byId,
    redirect: (id) => ask('personRedirects', { ids: [id] })?.[id] ?? null,
    byEmail: (email) => {
      const ids = ask('personIdsForEmail', { email }) ?? []
      return ids.map(byId).filter((person): person is PersonCandidate => Boolean(person))
    },
    nameCandidates,
    unavailableMessage: () => ((readModel ? failed.size > 0 : !listPersonSummaries) ? readModelUnavailableMessage : ''),
    sharesNameWithAnother: (id) => {
      const person = byId(id)
      if (!person) return false
      const key = personFullNameKey(person)
      if (!key) return false
      if (!readModel) {
        // No index: the fallback name search is the only source (bounded, like nameCandidates).
        return nameCandidates(candidateFullName(person)).some((other) => other.id !== id && personFullNameKey(other) === key)
      }
      const holders = ask('personFullNameHolders', { names: [key] })?.[key] ?? []
      // A holder whose loaded record (an unsaved rename) no longer has the name does not count.
      return holders.some((holderId) => {
        const loaded = recordsById.get(holderId)
        return holderId !== id && (!loaded || personFullNameKey(loaded) === key)
      })
    },
  }
}

/** `ambiguousIds`: the people a text matched when it named several (no id is chosen). */
export type PersonReferenceResolution = { id: string; label: string; ambiguousIds?: readonly string[] }

/**
 * The person `text` names and the label that resolves back to them, over `view` (the
 * resolver over the read model's bounded lookups): `{ id: '', label: '' }` when nobody, or
 * several people, match. Pure over the view, so render and `resolveReadModelView` share it.
 */
export function personReferenceOverView(
  view: ReadModelView | null | undefined,
  text: string,
  options: { personRecords?: readonly PersonRecord[]; currentUserId?: string } = {},
): PersonReferenceResolution {
  if (!view) return { id: '', label: '' }
  const directory = makePersonDirectory({ personRecords: options.personRecords ?? [], readModel: view })
  const resolution = resolvePersonReference(text, { directory, currentUserId: options.currentUserId ?? '' })
  // Several people match: no id, but the caller can say so (never a silent first match).
  if (resolution.status === 'ambiguous') return { id: '', label: '', ambiguousIds: resolution.ids }
  if (resolution.status !== 'resolved') return { id: '', label: '' }
  const person = directory.byId(resolution.id)
  return { id: resolution.id, label: person ? personReferenceLabelFor(person, directory.sharesNameWithAnother(person.id)) : resolution.id }
}

/**
 * Event-time person resolution (a picked option, a dictated name, a typed name being
 * added): each text through the reader, waiting for the answers — never the render
 * view's cache, which holds only questions render already asked (READ-7).
 */
export function resolvePersonReferencesOverReader(
  reader: ReadModelReader | null | undefined,
  texts: readonly string[],
  options: { personRecords?: readonly PersonRecord[]; currentUserId?: string } = {},
): Promise<PersonReferenceResolution[]> {
  if (!reader) return Promise.resolve(texts.map(() => ({ id: '', label: '' })))
  return resolveReadModelView(reader, (view) => texts.map((text) => personReferenceOverView(view, text, options)))
}

/**
 * The choosing moment for typed @mentions (Promote to task, Quick Entry): each
 * @mention is resolved once, here, when the task is created (KIND-3). An empty
 * id or ambiguousIds is the caller's to leave in the title.
 */
export function resolveTypedMentions(
  reader: ReadModelReader | null | undefined,
  mentions: readonly string[],
  options: { personRecords?: readonly PersonRecord[]; currentUserId?: string } = {},
): Promise<PersonReferenceResolution[]> {
  return resolvePersonReferencesOverReader(reader, mentions, options)
}

/** Display label for a person that resolves back to the same person: the
 *  name, disambiguated with the primary email (or the id) when another person
 *  has the same name. */
export function personReferenceLabelFor(person: PersonCandidate, sharesName: boolean) {
  const name = candidateFullName(person) || person.id
  if (!sharesName) return name
  const email = person.emails?.[0]
  return email ? `${name} <${email}>` : `${name} (${person.id})`
}

/** How many OTHER people fold to `fullName` (same-name people are allowed;
 *  the person panel only notes it). A bounded read-model lookup of that name. */
export function countOtherPeopleNamed(
  readModel: ReadModelView | null | undefined,
  personId: string,
  fullName: string,
): number {
  const key = foldPersonText(fullName)
  if (!key) return 0
  const holders = readModelValue(readModelRead(() => readModel?.read('personFullNameHolders', { names: [key] })), {})
  return (holders[key] ?? []).filter((id) => id !== personId).length
}
