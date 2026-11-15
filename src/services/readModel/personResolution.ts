import { resolvePersonReference, type PersonCandidate, type PersonDirectory, type PersonResolutionVia } from '../../domain/personResolver'
import { queryPersonCandidatesByIds, queryPersonIdsForEmail, queryPersonNameMatches, queryPersonRedirects, type PersonCandidateRow } from './personIndex'
import type { ReadModelDb } from './vaultScope'

// The one person resolver (src/domain/personResolver.ts) run where the index lives, for a
// native chooser with no web view: the iPad paper editor resolves handwritten or typed
// assignee text through the iOS device index owner (`DeviceIndexOwner.resolvePerson`,
// ios/PoutineMobileCore), which runs this operation in its JavaScriptCore reader (READ-6,
// READ-7, KIND-3). Every lookup is one of the people index's bounded queries — the same ones
// the window's directory (src/app/personDirectory.ts) asks for — never a read of the whole
// person table (READ-1).

/** The text's person, or why there is none: an ambiguous answer never picks (KIND-3). */
export type PersonTextResolution =
  | { status: 'resolved'; id: string; via: PersonResolutionVia; person: PersonCandidateRow | null }
  | { status: 'ambiguous'; ids: string[]; via: PersonResolutionVia }
  | { status: 'none' }

/** The resolver's directory over the people index of `db` (bounded lookups only). */
function personDirectoryOverIndex(db: ReadModelDb): PersonDirectory {
  const byIds = (ids: readonly string[]): PersonCandidate[] => queryPersonCandidatesByIds(db, ids)
  return {
    byId: (id) => byIds([id]).find((person) => person.id === id) ?? null,
    redirect: (id) => queryPersonRedirects(db, [id])[id] ?? null,
    byEmail: (email) => byIds(queryPersonIdsForEmail(db, email)),
    nameCandidates: (queryHint) => {
      const matches = queryPersonNameMatches(db, queryHint)
      return [...matches.name, ...matches.firstName, ...matches.prefix, ...matches.fuzzy]
    },
  }
}

/** `text` resolved once, at its choosing moment, with the resolved person's row (its label). */
export function queryPersonTextResolution(db: ReadModelDb, text: string, currentUserId: string): PersonTextResolution {
  const resolution = resolvePersonReference(String(text ?? ''), { directory: personDirectoryOverIndex(db), currentUserId: String(currentUserId ?? '') })
  if (resolution.status !== 'resolved') return resolution
  const person = queryPersonCandidatesByIds(db, [resolution.id]).find((row) => row.id === resolution.id) ?? null
  return { ...resolution, person }
}
