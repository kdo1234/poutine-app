import { missingObjectLabel } from '../domain/liveObjectLabel'
import { isConfiguredObjectId } from '../domain/objectStorage'
import type { ResolvedObjectReference } from '../domain/objectReferences'
import { datedReferenceLabel, datedReferenceLabelSeparator, datesForCompactDateLabel, fuzzyReference } from '../domain/references'
import { foldNameForComparison, sameFoldedName } from '../domain/nameFolding'
import type { ObjectKind } from '../domain/types'
import { readModelConfigForKind } from '../services/readModel/config'
import { objectSchemas, type ObjectSchema } from '../domain/objectSchemas'
import type { ReadModelView } from '../services/readModel/client/types'
import type { ReadModelOpArgs, ReadModelOpName, ReadModelOpResult } from '../services/readModel/client/ops'
import { createObjectLinkSearch, objectLinkRowTitle, type ObjectReferenceSearch } from './objectLinkSearch'
import { objectPickerSizes } from '../domain/objectPickerSizes'

/**
 * Reference-field pickers, label lookups and dictation matching for any
 * referenced kind, keyed only by the field's schema `references` kind: no
 * per-kind option lists, no loaded-record arrays. Options are the bounded
 * read-model search (`createObjectLinkSearch` narrowed to the kind); labels and
 * ids are single-object lookups; dictation ranks the kind's bounded
 * name-candidate list. A kind whose schema names a `referenceLabelDateField`
 * (transcripts, papers) is labelled "<date> · <name>" (`datedReferenceLabel`)
 * in options and labels alike, and those labels resolve back to ids. With no
 * read model every answer is empty.
 */

/** The read-model view reference lookups read through (READ-7). */
export type ReferenceSearchSource = ReadModelView | null | undefined

export interface ReferenceSearches {
  /** False with no read model, or after a read-model read failed: every answer
   *  below is then empty and unknown (fail closed; show readModelUnavailableMessage). */
  readonly available: boolean
  /** Debounce-ready search for one referenced kind (memoized per kind). */
  forKind: (kind: ObjectKind) => ObjectReferenceSearch
  /**
   * The ids a dictated, commanded or extracted text names, for a choosing moment only
   * (`src/app/referenceChoosing.ts`, KIND-3): an existing id, or the objects whose display
   * title (or dated label) is exactly the text, at most 2 (enough to tell "exactly one").
   */
  idsForText: (kind: ObjectKind, value: string) => string[]
  /** Display title of one object. Missing when a successful lookup finds nothing; '' while loading or on error. */
  labelForId: (kind: ObjectKind, id: string) => string
  /** The display title dictated `text` most likely means, '' when nothing is close. */
  dictationMatch: (kind: ObjectKind, text: string) => string
}

/** The read-model column that dates a kind's reference labels (schema `referenceLabelDateField`), or ''. */
function referenceLabelDateColumn(kind: ObjectKind): string {
  const field = (objectSchemas[kind] as ObjectSchema | undefined)?.referenceLabelDateField ?? ''
  return field && readModelConfigForKind(kind)?.fields.some((entry) => entry.key === field) ? field : ''
}

export function createReferenceSearches(index: ReferenceSearchSource): ReferenceSearches {
  const searches = new Map<ObjectKind, ObjectReferenceSearch>()
  /** The last read-model read failed: answers are unknown until one succeeds (READ-5). */
  let failed = false
  // An answer still loading reads as the fallback without marking the searches failed.
  const read = <N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N>, fallback: ReadModelOpResult<N>): ReadModelOpResult<N> => {
    if (!index) return fallback
    const answer = index.state(op, args)
    if (answer.status === 'success' && answer.data !== undefined) {
      failed = false
      return answer.data
    }
    if (answer.status === 'error') failed = true
    return fallback
  }
  const datedLabels = new Map<string, string>()
  /** Folded dated label → id for every dated label this instance has shown (an unnamed object's label is its date alone). */
  const idsByDatedLabel = new Map<string, string>()
  /** Dated labels for `references` of a dated kind: one bounded column lookup for the uncached ids. */
  const withDatedTitles = (kind: ObjectKind, references: readonly ResolvedObjectReference[]): ResolvedObjectReference[] => {
    const dateColumn = referenceLabelDateColumn(kind)
    if (!dateColumn || references.length === 0) return [...references]
    const missing = references.filter((reference) => !datedLabels.has(`${kind}\u0000${reference.id}`)).map((reference) => reference.id)
    if (missing.length) {
      const values = read('objectColumnValues', { kind, ids: missing, columns: [dateColumn, 'createdAt'] }, {})
      for (const reference of references) {
        const row = values[reference.id]
        if (!row) continue
        const name = reference.title === reference.id ? '' : reference.title
        const label = datedReferenceLabel(row[dateColumn] || row.createdAt, name)
        datedLabels.set(`${kind}\u0000${reference.id}`, label)
        idsByDatedLabel.set(`${kind}\u0000${foldNameForComparison(label)}`, reference.id)
      }
    }
    return references.map((reference) => {
      const label = datedLabels.get(`${kind}\u0000${reference.id}`)
      return label ? { ...reference, title: label } : reference
    })
  }
  const forKind = (kind: ObjectKind) => {
    let search = searches.get(kind)
    if (!search) {
      const base = createObjectLinkSearch(index, { kinds: [kind] })
      // A dated label in the box ("Sun, May 10 · Standup") searches by its name part.
      if (referenceLabelDateColumn(kind)) {
        const dated: ObjectReferenceSearch = (query, limit, excludeId) => withDatedTitles(kind, base(datedLabelNamePart(query), limit, excludeId))
        dated.unavailable = () => base.unavailable?.() || failed
        dated.loading = base.loading
        search = dated
      } else {
        search = base
      }
      searches.set(kind, search)
    }
    return search
  }
  const labelForId = (kind: ObjectKind, id: string) => {
    const trimmed = id.trim()
    if (!trimmed || !index) return ''
    const answer = index.state('globalSearchRowsByIds', { kind, ids: [trimmed] })
    if (answer.status !== 'success' || !Array.isArray(answer.data)) {
      if (answer.status === 'error') failed = true
      return ''
    }
    failed = false
    if (answer.data.length === 0) return missingObjectLabel
    const row = answer.data[0]
    if (!row) return ''
    const title = objectLinkRowTitle(row).trim() || row.id
    return withDatedTitles(kind, [{ kind, id: row.id, title, exists: true }])[0]?.title ?? title
  }
  const idsWithTitle = (kind: ObjectKind, title: string, archive: 'active' | 'withArchived', limit: number) =>
    read('objectIdsWithTitle', { kind, title, options: { archive, limit } }, [])
  const idsForText = (kind: ObjectKind, value: string): string[] => {
    const trimmed = value.trim()
    if (!trimmed) return []
    if (isConfiguredObjectId(trimmed)) {
      return read('globalSearchRowsByIds', { kind, ids: [trimmed] }, []).length ? [trimmed] : []
    }
    const active = idsWithTitle(kind, trimmed, 'active', 2)
    if (active.length) return active
    let searchText = trimmed
    if (referenceLabelDateColumn(kind)) {
      const shown = idsByDatedLabel.get(`${kind}\u0000${foldNameForComparison(trimmed)}`)
      if (shown) return [shown]
      // A date alone is an unnamed object's label: the objects on that date, checked against it (READ-1).
      const dateColumn = referenceLabelDateColumn(kind)
      const onDate = trimmed.includes(datedReferenceLabelSeparator.trim()) ? [] : datesForCompactDateLabel(trimmed)
      if (onDate.length) {
        const ids = read('objectIdsWithColumnValue', { kind, column: dateColumn, values: onDate, limit: datedLabelCandidateLimit }, [])
        const titles = ids.length ? read('globalSearchRowsByIds', { kind, ids }, []) : []
        const unnamed = titles.map((row) => ({ kind, id: row.id, title: objectLinkRowTitle(row).trim() || row.id, exists: true }))
        const matches = withDatedTitles(kind, unnamed).filter((reference) => sameTitle(reference.title, trimmed))
        if (matches.length) return matches.slice(0, 2).map((reference) => reference.id)
      }
      // "<date> · <name>": the objects named <name> whose dated label is the value.
      const separator = trimmed.indexOf(datedReferenceLabelSeparator.trim())
      const name = separator >= 0 ? trimmed.slice(separator + 1).trim() : ''
      const candidates = name ? idsWithTitle(kind, name, 'withArchived', datedLabelCandidateLimit) : []
      const dated = withDatedTitles(kind, candidates.map((id) => ({ kind, id, title: name, exists: true })))
      const matches = dated.filter((reference) => sameTitle(reference.title, trimmed))
      if (matches.length) return matches.slice(0, 2).map((reference) => reference.id)
      // A truncated name ("…") is matched through the search below, by its visible part.
      if (name) searchText = name.replace(/…$/u, '')
    }
    // A title spanning lines (a note's first line) or a truncated dated label is matched through the picker's own search.
    return forKind(kind)(searchText, objectPickerSizes.referencePicker).filter((reference) => sameTitle(reference.title, trimmed)).slice(0, 2).map((reference) => reference.id)
  }
  const dictationMatch = (kind: ObjectKind, text: string) => {
    if (!text.trim()) return ''
    const titles = read('objectTitleMatches', { kind, query: text }, [])
      .map((candidate) => candidate.title.trim())
      .filter(Boolean)
    return fuzzyReference(text, titles)
  }
  return {
    get available() { return Boolean(index) && !failed },
    forKind,
    idsForText,
    labelForId,
    dictationMatch,
  }
}

/** The name part of a typed "<date> · <name>" label (without a trailing "…"), else the text as typed. */
function datedLabelNamePart(value: string) {
  const separator = value.indexOf(datedReferenceLabelSeparator.trim())
  return separator >= 0 ? value.slice(separator + 1).trim().replace(/…$/u, '') : value
}

/** Same-named objects of a dated kind checked against a typed "<date> · <name>" label. */
const datedLabelCandidateLimit = 50

function sameTitle(left: string, right: string) {
  return sameFoldedName(left, right)
}

/** A resolved reference for one object by id. Missing means the lookup succeeded and the object is gone (`exists: false`). A blank label is still loading or failed, and shows the id. */
export function resolvedReferenceFromReadModel(index: ReferenceSearchSource, kind: ObjectKind, id: string): ResolvedObjectReference {
  const title = referenceSearchesFor(index).labelForId(kind, id)
  const missing = title === missingObjectLabel
  return { kind, id, title: title || id, exists: Boolean(title) && !missing }
}

const searchesByIndex = new WeakMap<object, ReferenceSearches>()
let unavailableSearches: ReferenceSearches | null = null

/** The shared `ReferenceSearches` for one read-model view (a view whose answers changed gets a fresh one). */
export function referenceSearchesFor(index: ReferenceSearchSource): ReferenceSearches {
  if (!index) return (unavailableSearches ??= createReferenceSearches(null))
  let searches = searchesByIndex.get(index)
  if (!searches) {
    searches = createReferenceSearches(index)
    searchesByIndex.set(index, searches)
  }
  return searches
}
