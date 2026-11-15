import { sameFoldedName } from '../domain/nameFolding'
import { isReferenceIdOf } from '../domain/referenceDraft'
import type { ObjectKind } from '../domain/types'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import type { ReadModelReader, ReadModelView } from '../services/readModel/client/types'
import { kindHookIfDeclared } from './kindHooks/kindHooks'
import { uiHooks } from './kindHooks/uiHooks.generated'
import type { ReferenceChoice, ReferenceChoosingOptions } from './referenceChoosingTypes'
import { referenceSearchesFor } from './referenceOptionSearch'
import { objectPickerSizes } from '../domain/objectPickerSizes'

/**
 * The choosing moment of a non-interactive chooser (KIND-3): dictation into a reference
 * field, a slash command, AI extraction, quick entry, the natural-language search, an
 * import. Its text is resolved here once, through the one resolver per kind (the
 * person resolver, `resolvePersonReference`, for people; the read model's exact
 * title / dated label lookup, `ReferenceSearches.idsForText`, for every other kind),
 * and what it stores is the id. Ambiguous or unmatched text is never stored as a
 * name: it stays unresolved text the user must pick from the field's options.
 *
 * This module (and the person resolver it calls) is the only place a name becomes an
 * id; `src/tests/referenceIdentityGuard.test.ts` keeps it that way.
 */

function choiceFromIds(ids: readonly string[]): ReferenceChoice {
  const [only] = ids
  if (ids.length === 1 && only !== undefined) return { status: 'resolved', id: only }
  return ids.length > 1 ? { status: 'ambiguous', ids } : { status: 'none' }
}

/** Resolves chooser text to one object of `kind` over a read-model view (event code: `chooseReferences`). */
export function chooseReferenceOverView(view: ReadModelView | null | undefined, kind: ObjectKind, text: string, options: ReferenceChoosingOptions = {}): ReferenceChoice {
  const trimmed = text.trim()
  if (!trimmed || !view) return { status: 'none' }
  const ownChooser = kindHookIfDeclared(uiHooks, kind, 'recordChooser')
  if (ownChooser) return ownChooser(view, trimmed, options, {})
  // Only the known objects of this kind (their id form says so) can answer.
  const known = (options.known ?? [])
    .filter((entry) => isReferenceIdOf(entry.id, kind) && (entry.id === trimmed || sameFoldedName(entry.title, trimmed)))
    .map((entry) => entry.id)
  if (known.length) return choiceFromIds([...new Set(known)])
  const searches = referenceSearchesFor(view)
  const exact = choiceFromIds(searches.idsForText(kind, trimmed))
  if (exact.status !== 'none' || !options.mode || options.mode === 'exact') return exact
  if (options.mode === 'unique') return choiceFromIds(searches.forKind(kind)(trimmed, objectPickerSizes.uniqueProbe).map((reference) => reference.id))
  const closest = searches.dictationMatch(kind, trimmed)
  return closest ? choiceFromIds(searches.idsForText(kind, closest)) : { status: 'none' }
}

/** Event-time: each text resolved through the reader, waiting for every answer (READ-7). */
export function chooseReferences(reader: ReadModelReader | null | undefined, kind: ObjectKind, texts: readonly string[], options: ReferenceChoosingOptions = {}): Promise<ReferenceChoice[]> {
  if (!reader) return Promise.resolve(texts.map(() => ({ status: 'none' as const })))
  return resolveReadModelView(reader, (view) => texts.map((text) => chooseReferenceOverView(view, kind, text, options)))
}

/**
 * A chooser with no user to pick that names objects by title on another system (the tracker
 * mirror's tracker teams): the one `kind` object titled exactly `title` (folded), an active
 * one first, else an archived one; two or more is ambiguous. One bounded exact-title lookup
 * per question (READ-1: never a capped page of rows searched by hand). Null when the read
 * model can't answer (READ-2: unknown, never "none").
 */
export function chooseByExactTitle(reader: ReadModelReader | null | undefined, kind: ObjectKind, title: string): Promise<ReferenceChoice | null> {
  const trimmed = title.trim()
  if (!trimmed) return Promise.resolve({ status: 'none' })
  if (!reader) return Promise.resolve(null)
  return resolveReadModelView(reader, (view) => {
    const idsWithTitle = (archive: 'active' | 'withArchived'): readonly string[] | null => {
      const answer = view.state('objectIdsWithTitle', { kind: kind, title: trimmed, options: { archive, limit: 2 } })
      if (answer.status === 'success') return answer.data ?? []
      return answer.status === 'error' ? null : []
    }
    const active = idsWithTitle('active')
    if (active === null) return null
    if (active.length > 0) return choiceFromIds(active)
    const any = idsWithTitle('withArchived')
    return any === null ? null : choiceFromIds(any)
  })
}

/** The id a choice resolved to, '' when ambiguous or unmatched. */
export function chosenReferenceId(choice: ReferenceChoice): string {
  return choice.status === 'resolved' ? choice.id : ''
}

/**
 * What a single-reference draft stores after a choosing moment: the chosen id, or the
 * text itself, which then shows as unresolved until the user picks (never a name match
 * at save time).
 */
export function referenceChoiceDraftValue(choice: ReferenceChoice, text: string): string {
  return chosenReferenceId(choice) || text.trim()
}
