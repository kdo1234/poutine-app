// The one person resolver (people-email-keyed.md §P1). Chat, pickers, AI
// extraction, the assistant `query_people` tool and the iPad paper editor (the
// iOS device index owner runs it for the editor: the `personTextResolution`
// operation, src/services/readModel/personResolution.ts) all turn text into a
// person through these steps, pinned by shared/contracts/person/person-resolution.json:
//
//   "(me)" suffix → me/i alias → person id, bare or as a "Name (person_id)"
//   label suffix (then a mergedIds redirect) →
//   email (several holders → the auto-merge survivor) → exact full name →
//   unique first name → unique name prefix (≥2 chars) → fuzzy (≥3 chars).
//
// A step that matches more than one person stops with `ambiguous`; there is
// no silent first match, and same-name people are allowed. Ids are never
// lookup tokens (they are opaque); email local parts are.
import { levenshteinDistance } from './editDistance'
import { normalizeEmail } from './personEmail'
import { personSurvivorId } from './personIds'
import { compareCodePoints } from './compareCodePoints'
import { foldPersonText } from './textFold'

export { foldPersonText }

export type PersonCandidate = {
  id: string
  firstName: string
  lastName?: string
  emails?: readonly string[]
  mergedIds?: readonly string[]
  favorite?: boolean
  archived?: boolean
  createdAt?: string
}

/** Where the resolver reads people from. The app backs it with bounded read-model
 *  queries (src/app/personDirectory.ts over `personNameMatches`; in the index owner,
 *  src/services/readModel/personResolution.ts); tests use a list. */
export interface PersonDirectory {
  byId: (id: string) => PersonCandidate | null
  /** Survivor id when `id` was merged away (a survivor's `mergedIds`). */
  redirect: (id: string) => string | null
  byEmail: (normalizedEmail: string) => readonly PersonCandidate[]
  /** The people name matching may pick for `queryHint` (the raw text): at least every
   *  person the name, first-name, prefix and fuzzy steps below would match against the
   *  whole directory, and every person whose folded full name or first name is the
   *  folded hint. A list directory answers everyone; the read model answers the
   *  `personNameMatches` tiers (a bounded superset, so every answer is the same). */
  nameCandidates: (queryHint: string) => readonly PersonCandidate[]
}

export type PersonResolutionVia = 'me' | 'id' | 'redirect' | 'email' | 'name' | 'first-name' | 'prefix' | 'fuzzy'

export type PersonResolution =
  | { status: 'resolved'; id: string; via: PersonResolutionVia }
  | { status: 'ambiguous'; ids: string[]; via: PersonResolutionVia }
  | { status: 'none' }

export type ResolvePersonOptions = {
  directory: PersonDirectory
  currentUserId?: string
}

const personIdPattern = /^person_[a-z0-9_]+$/
const none: PersonResolution = { status: 'none' }

/** `/^.*\S\s+\((person_[a-z0-9_]+)\)$/u`'s group: a one-line label, space, then `(person_id)` at the end. */
function labelledPersonId(trimmed: string): string | undefined {
  const tag = /\((person_[a-z0-9_]+)\)$/u.exec(trimmed)
  if (!tag) return undefined
  const prefix = trimmed.slice(0, tag.index)
  const label = prefix.trimEnd()
  if (label.length === 0 || label.length === prefix.length || /[\n\r\u2028\u2029]/u.test(label)) return undefined
  return tag[1]
}

export function resolvePersonReference(text: string, options: ResolvePersonOptions): PersonResolution {
  const { directory } = options
  const currentUserId = options.currentUserId ?? ''
  // Stryker disable next-line StringLiteral: equivalent — any placeholder for missing text resolves to nobody
  const trimmed = String(text ?? '').trim()
  if (!trimmed) return none

  const meTag = /\(me\)$/iu.exec(trimmed)
  const meLabel = meTag ? trimmed.slice(0, meTag.index) : ''
  const meLabelTrimmed = meLabel.trimEnd()
  if (meTag && meLabelTrimmed.length < meLabel.length) {
    const me = currentPerson(directory, currentUserId)
    const label = meLabelTrimmed
    return me && foldPersonText(label) === foldPersonText(candidateFullName(me)) ? resolved(me.id, 'me') : none
  }
  const alias = trimmed.toLowerCase()
  if (alias === 'me' || alias === 'i') {
    const me = currentPerson(directory, currentUserId)
    return me ? resolved(me.id, 'me') : none
  }

  // A bare id, or the disambiguated label of a same-name person
  // ("Casey Morgan (person_c3c3c3c3)", see personReferenceLabel).
  const labelledId = labelledPersonId(trimmed)
  const idQuery = labelledId ?? (personIdPattern.test(trimmed) ? trimmed : '')
  if (idQuery) {
    if (directory.byId(idQuery)) return resolved(idQuery, 'id')
    const survivor = directory.redirect(idQuery)
    return survivor ? resolved(survivor, 'redirect') : none
  }

  const email = normalizeEmail(trimmed)
  if (email) {
    const holders = directory.byEmail(email)
    if (holders.length === 0) return none
    return resolved(personSurvivorId(holders), 'email')
  }

  const query = foldPersonText(trimmed)
  if (!query) return none
  const people = uniqueById(directory.nameCandidates(trimmed))

  const fullName = pick(people.filter((person) => foldPersonText(candidateFullName(person)) === query), 'name')
  if (fullName) return fullName
  const firstName = pick(people.filter((person) => foldPersonText(person.firstName) === query), 'first-name')
  if (firstName) return firstName
  const queryLength = Array.from(query).length
  if (queryLength >= 2) {
    const prefix = pick(people.filter((person) => personNameTokens(person).some((token) => token.startsWith(query))), 'prefix')
    if (prefix) return prefix
  }
  if (queryLength >= 3) return fuzzy(query, people)
  return none
}

/** The current user as a live person: itself, or the survivor it was merged into (its
 *  `mergedIds` redirect); null when there is none or the person no longer exists. */
function currentPerson(directory: PersonDirectory, currentUserId: string): PersonCandidate | null {
  if (!currentUserId) return null
  const me = directory.byId(currentUserId)
  if (me) return me
  const survivor = directory.redirect(currentUserId)
  return survivor ? directory.byId(survivor) : null
}

/** The resolved id, or '' when nothing or several people match. */
export function resolvedPersonId(text: string, options: ResolvePersonOptions): string {
  const resolution = resolvePersonReference(text, options)
  return resolution.status === 'resolved' ? resolution.id : ''
}

export function candidateFullName(person: Pick<PersonCandidate, 'firstName' | 'lastName'>) {
  // Stryker disable next-line MethodExpression: equivalent — every caller compares the name folded (trimmed, spaces collapsed)
  return [person.firstName, person.lastName ?? ''].map((part) => part.trim()).filter(Boolean).join(' ')
}

export function personDirectoryFromCandidates(people: readonly PersonCandidate[]): PersonDirectory {
  const byId = new Map(people.map((person) => [person.id, person]))
  return {
    byId: (id) => byId.get(id) ?? null,
    redirect: (id) => {
      const survivors = people.filter((person) => person.mergedIds?.includes(id)).map((person) => person.id).sort(compareCodePoints)
      return survivors[0] ?? null
    },
    // Stryker disable next-line ArrayDeclaration: equivalent — a placeholder is not an email
    byEmail: (email) => people.filter((person) => (person.emails ?? []).some((candidate) => normalizeEmail(candidate) === email)),
    nameCandidates: () => people,
  }
}

function resolved(id: string, via: PersonResolutionVia): PersonResolution {
  return { status: 'resolved', id, via }
}

function pick(matches: readonly PersonCandidate[], via: PersonResolutionVia): PersonResolution | null {
  if (matches.length === 0) return null
  const [only] = matches
  if (matches.length === 1 && only) return resolved(only.id, via)
  return { status: 'ambiguous', ids: matches.map((person) => person.id).sort(compareCodePoints), via }
}

/** The folded name tokens the prefix step matches (first name, last name, full name);
 *  the read model indexes the same tokens (personIndex.ts). */
function personNameTokens(person: Pick<PersonCandidate, 'firstName' | 'lastName'>) {
  // Stryker disable next-line StringLiteral,MethodExpression: equivalent — an empty token never prefix-matches a 2+ character query and is 3+ edits from a fuzzy one
  return [person.firstName, person.lastName ?? '', candidateFullName(person)].map(foldPersonText).filter(Boolean)
}

/** The tokens the fuzzy step measures (name tokens and email local parts); the read
 *  model indexes the same tokens for its trigram candidates (personIndex.ts). */
export function personFuzzyTokens(person: Pick<PersonCandidate, 'firstName' | 'lastName' | 'emails'>) {
  // Stryker disable next-line ArrayDeclaration,MethodExpression: equivalent — a placeholder or empty local part is never within fuzzy distance
  const localParts = (person.emails ?? []).map((email) => normalizeEmail(email).split('@')[0] ?? '').filter(Boolean)
  return [...personNameTokens(person), ...localParts]
}

/** The largest edit distance the fuzzy step accepts for a folded query of `length` code points. */
export function personFuzzyMaxDistance(length: number) {
  return length <= 5 ? 1 : 2
}

function fuzzy(query: string, people: readonly PersonCandidate[]): PersonResolution {
  const maxDistance = personFuzzyMaxDistance(Array.from(query).length)
  let best = Number.POSITIVE_INFINITY
  let winners: PersonCandidate[] = []
  for (const person of people) {
    let distance = Number.POSITIVE_INFINITY
    for (const token of personFuzzyTokens(person)) distance = Math.min(distance, personEditDistance(query, token))
    if (distance > maxDistance) continue
    if (distance < best) {
      best = distance
      winners = [person]
    } else if (distance === best) {
      winners.push(person)
    }
  }
  const [onlyWinner] = winners
  if (winners.length === 1 && onlyWinner) return resolved(onlyWinner.id, 'fuzzy')
  const favorites = winners.filter((person) => person.favorite === true)
  const [onlyFavorite] = favorites
  if (favorites.length === 1 && onlyFavorite) return resolved(onlyFavorite.id, 'fuzzy')
  return winners.length > 1 ? { status: 'ambiguous', ids: winners.map((person) => person.id).sort(compareCodePoints), via: 'fuzzy' } : none
}

function uniqueById(people: readonly PersonCandidate[]) {
  const seen = new Map<string, PersonCandidate>()
  for (const person of people) if (!seen.has(person.id)) seen.set(person.id, person)
  return [...seen.values()]
}

/** Levenshtein distance over code points (the fuzzy step's measure; the read model pre-filters its trigram candidates with it). */
export function personEditDistance(left: string, right: string) {
  return levenshteinDistance(left, right)
}
