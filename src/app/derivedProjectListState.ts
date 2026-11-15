import type { ProjectListSort } from '../domain/objectListConfig'
import { compareText } from '../domain/appLocale'
import { applySortDirection, type SortDirection } from '../domain/objectSortModel'
import { shapeTree, type ShapedTreeRow } from '../domain/selfParentTree'
import type { ProjectListRow } from '../services/readModel'
import { compareCodePoints } from '../domain/compareCodePoints'
import { draftedProjectParentId } from './projectLocation'

export type DerivedProjectListState = {
  hierarchicalProjectListRows: Array<ShapedTreeRow<ProjectListRow>>
}

export type ProjectListSiblingOrder = { sort?: ProjectListSort; direction?: SortDirection }

/** The project list's hierarchy, from its read-model rows (drafted parents included). */
export function buildDerivedProjectListState(input: {
  filteredProjectReadModelRows: readonly ProjectListRow[]
  draftField: (key: string, field: string, fallback: unknown) => unknown
  sort?: ProjectListSort
  direction?: SortDirection
}): DerivedProjectListState {
  return {
    hierarchicalProjectListRows: hierarchicalProjectListRows(input.filteredProjectReadModelRows, input.draftField, {
      sort: input.sort,
      direction: input.direction,
    }),
  }
}

/** Name stays the numeric collation. Updated and activity are those fields. Anything else is name. */
function projectListSiblingSort(sort: string | undefined): ProjectListSort {
  return sort === 'updated' || sort === 'activity' ? sort : 'name'
}

/**
 * Sibling order for the active project-list sort. A tie keeps numeric name order
 * (arrival order is the tree's last resort). Direction flips only the active field.
 */
export function compareProjectListSiblings(sort: string | undefined, direction: SortDirection = 'asc') {
  const field = projectListSiblingSort(sort)
  const nameOf = (row: ProjectListRow) => row.name || row.title
  return (left: ProjectListRow, right: ProjectListRow) => {
    const primary = field === 'updated'
      ? compareCodePoints(left.updatedAt, right.updatedAt)
      : field === 'activity'
        ? (left.activityCount ?? 0) - (right.activityCount ?? 0)
        : compareText(nameOf(left), nameOf(right))
    return applySortDirection(primary, direction) || compareText(nameOf(left), nameOf(right))
  }
}

/** The rows as a tree (A1: every row kept; a cycle member or a row whose parent is not listed is
 *  a marked root). The parent is the drafted one, so an unsaved reparent shows at once.
 *  Siblings follow the active sort inside each parent. Name stays compareText. */
export function hierarchicalProjectListRows(
  rows: readonly ProjectListRow[],
  draftField: (key: string, field: string, fallback: unknown) => unknown,
  order: ProjectListSiblingOrder = {},
): Array<ShapedTreeRow<ProjectListRow>> {
  return shapeTree(
    rows,
    (row) => draftedProjectParentId(row, draftField),
    (row) => row.name || row.title,
    compareProjectListSiblings(order.sort, order.direction ?? 'asc'),
  )
}
