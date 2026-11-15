import type { RelatedSectionStyle } from './relatedSectionRulesFromKind'
import type { ObjectReadModelListQueryInput } from './readModelListRows'
import { READ_MODEL_RELATED_LIST_LIMIT } from './readModelListRows'
import { relatedSearchValue } from './relatedListFilters'
import type { RelatedSectionQuery } from './relatedSectionQuery'
import { querySourceReadModelRows } from './sourceReadModelRows'

/**
 * The Sources section of a task, project, person or chat panel (SRC-U7, READ-1). Its rows are the
 * sources linked to the parent by `taskId`, `projectId`, `personId` or `chatId`, read through the
 * source read model. A source is made by importing or dropping a file, so the section has no create
 * button (empty `createLabel`) and an empty section is not drawn.
 */
export const relatedSourceSectionStyle = {
  createLabel: '',
  filterPlaceholder: 'Search',
} satisfies RelatedSectionStyle

/** The parent link filter of the source read model. */
export type RelatedSourceLink = { taskId: string } | { projectId: string } | { personId: string } | { chatId: string }

export const relatedSourceQueryRows: RelatedSectionQuery['queryRows'] = (readModel, input) => querySourceReadModelRows(readModel, input as ObjectReadModelListQueryInput<'source'>)

export function relatedSourceSectionQuery(deps: {
  parentId: string | undefined
  filterRecord: Record<string, string>
  link: RelatedSourceLink | null
}): RelatedSectionQuery {
  const search = relatedSearchValue(deps.filterRecord, deps.parentId ?? '')
  const base = { relatedKind: 'source' as const, search, limit: READ_MODEL_RELATED_LIST_LIMIT, queryRows: relatedSourceQueryRows }
  if (!deps.parentId || !deps.link) return { ...base, filters: null, link: null }
  return { ...base, filters: { archive: 'active' }, link: deps.link }
}

/** A section with no create button (the Sources section) that is empty and unsearched has nothing to show or create from. */
export function relatedSourceSectionHidden(model: { createLabel: string; total: number; filterValue: string }): boolean {
  return model.createLabel === '' && model.total === 0 && model.filterValue.trim() === ''
}
