import type { ObjectKind, ObjectKindRecordMap } from '../domain/types'
import type { ReadModelListRow } from '../services/readModel'
import type { TaskOrderContext } from './useObjectDragAndDrop'
import type { ObjectReadModelListQueryInput, ObjectReadModelListQueryResult, ReadModelListQuerySource } from './readModelListRows'
import { objectRecordsFromConfiguredReadModelRows } from './readModelListRows'
import { queryRelatedReadModelRows, relatedReadModelQueryPair } from './readModelQueryInputs'

/**
 * Person, project and task related sections share this read (KIND-2).
 * Each section keeps its own search. The parent link (assignee, project, or
 * parent), the reorder context and the list limit are arguments of this one
 * call. Titles, order and which sections exist stay with the panel.
 */
export type RelatedSectionQuery = {
  relatedKind: ObjectKind
  search: string
  /** Null when the parent is unsaved: the section is not read. */
  filters: object | null
  /** Assignee, project id (or subtree), or parent id. Null skips the read. */
  link: object | null
  limit: number
  /** Omitted for a note section, which has no today column. */
  today?: string
  currentUserId?: string
  reorderContext?: TaskOrderContext
  reorderTaskId?: string
  /** The kind's SQL list read (`queryTaskReadModelRows` and the others). */
  queryRows: (
    readModel: ReadModelListQuerySource | null | undefined,
    input: ObjectReadModelListQueryInput<ObjectKind>,
  ) => ObjectReadModelListQueryResult<ObjectKind>
}

export type RelatedSectionList = {
  records: Array<ObjectKindRecordMap[ObjectKind]>
  rows: Array<ReadModelListRow<ObjectKind>>
  total: number
  /** The unfiltered read answered (not loading, not an error). */
  settled: boolean
  reorderContext: TaskOrderContext | undefined
  reorderTaskId: string | undefined
}

export function relatedListRowsForRecords<Row extends { id: string }>(
  records: readonly { id: string }[],
  rows: readonly Row[],
): Row[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  return records.flatMap((record) => {
    const row = byId.get(record.id)
    return row ? [row] : []
  })
}

function emptyRelatedSection(section: RelatedSectionQuery): RelatedSectionList {
  return {
    records: [],
    rows: [],
    total: 0,
    settled: false,
    reorderContext: section.reorderContext,
    reorderTaskId: section.reorderTaskId,
  }
}

function relatedSectionQueryPair(section: RelatedSectionQuery) {
  if (!section.filters || !section.link) return null
  return relatedReadModelQueryPair({
    search: section.search,
    filters: section.filters as ObjectReadModelListQueryInput<ObjectKind>['filters'],
    extraFilters: section.link as ObjectReadModelListQueryInput<ObjectKind>['extraFilters'],
    limit: section.limit,
    ...(section.today ? { today: section.today } : {}),
    ...(section.currentUserId ? { currentUserId: section.currentUserId } : {}),
  })
}

function loadRelatedSection(
  readModel: ReadModelListQuerySource | null | undefined,
  section: RelatedSectionQuery,
): RelatedSectionList {
  const query = relatedSectionQueryPair(section)
  if (!query) return emptyRelatedSection(section)
  const { rows, allRows } = queryRelatedReadModelRows(readModel, query, section.queryRows)
  return {
    records: objectRecordsFromConfiguredReadModelRows(section.relatedKind, rows?.rows ?? []),
    rows: rows?.rows ?? [],
    total: allRows?.totalCount ?? 0,
    settled: Boolean(allRows && !allRows.loading && !allRows.error),
    reorderContext: section.reorderContext,
    reorderTaskId: section.reorderTaskId,
  }
}

/** Each spec of a person, project or task panel with the list its query loaded (one call for every section). */
export function withRelatedSectionLists<Spec extends { query: RelatedSectionQuery }>(
  readModel: ReadModelListQuerySource | null | undefined,
  specs: readonly Spec[],
): { spec: Spec; list: RelatedSectionList }[] {
  return specs.map((spec) => ({ spec, list: loadRelatedSection(readModel, spec.query) }))
}

/** One call for every related section of a person, project or task panel. */
export function queryRelatedSections(
  readModel: ReadModelListQuerySource | null | undefined,
  sections: readonly RelatedSectionQuery[],
): RelatedSectionList[] {
  return sections.map((section) => loadRelatedSection(readModel, section))
}
