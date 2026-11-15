import { compareText } from './appLocale'
import { pushToMapList } from './mapList'

/**
 * Tree shaping for self-parenting kinds (a project's parentProjectId, a task's parentTaskId):
 * rows in, depth-first rows with their level out (A1). It NEVER drops a row. A row whose parent
 * is not among the rows (archived, filtered out, off the page or missing) becomes a root marked
 * `orphan`; a row that is its own parent, or a member of a parent cycle, becomes a root marked
 * `cycle`, with whatever hangs below it. Siblings (roots included) are ordered by
 * `compareSiblings`, or by `labelOf` with compareText (display order, L10N-12) when that is omitted, and keep
 * arrival order when that compare is equal.
 */
export type SelfParentTreeMarker = 'cycle' | 'orphan'

export type ShapedTreeRow<Row> = { row: Row; level: number; marker?: SelfParentTreeMarker }

export function shapeTree<Row extends { id: string }>(
  rows: readonly Row[],
  parentOf: (row: Row) => string,
  labelOf: (row: Row) => string = (row) => row.id,
  compareSiblings?: (left: Row, right: Row) => number,
): ShapedTreeRow<Row>[] {
  const indexOf = new Map(rows.map((row, index) => [row.id, index]))
  const compareRows = (left: Row, right: Row) => (
    (compareSiblings ?? ((one, other) => compareText(labelOf(one), labelOf(other))))(left, right)
    || (indexOf.get(left.id) ?? 0) - (indexOf.get(right.id) ?? 0)
  )
  const parentById = new Map(rows.map((row) => [row.id, parentOf(row).trim()]))
  const cycleMember = (row: Row) => {
    const seen = new Set<string>()
    let parentId = parentById.get(row.id)
    while (parentId && !seen.has(parentId)) {
      if (parentId === row.id) return true
      seen.add(parentId)
      parentId = parentById.get(parentId)
    }
    return false
  }
  const children = new Map<string, Row[]>()
  const roots: Array<{ row: Row; marker?: SelfParentTreeMarker }> = []
  for (const row of rows) {
    const parentId = parentOf(row).trim()
    if (!parentId) roots.push({ row })
    else if (!indexOf.has(parentId)) roots.push({ row, marker: 'orphan' })
    else pushToMapList(children, parentId, row)
    // Every cycle member is a candidate root; `visit` places a whole cycle from its first by the
    // sibling compare and skips the rest, so a cycle shows as one root.
    if (cycleMember(row)) roots.push({ row, marker: 'cycle' })
  }
  for (const [parentId, group] of children) children.set(parentId, [...group].sort(compareRows))
  roots.sort((left, right) => compareRows(left.row, right.row))
  const shaped: ShapedTreeRow<Row>[] = []
  const placed = new Set<string>()
  const visit = (row: Row, level: number, marker?: SelfParentTreeMarker) => {
    if (placed.has(row.id)) return
    placed.add(row.id)
    shaped.push(marker ? { row, level, marker } : { row, level })
    for (const child of children.get(row.id) ?? []) visit(child, level + 1)
  }
  for (const { row, marker } of roots) visit(row, 0, marker)
  return shaped
}

/**
 * From `id` upward through `parentOf`, using only `rows` (the id first, then its parent).
 * `incomplete` when a parent id is not among the rows. A cycle stops and is not incomplete.
 */
export function selfParentChain<Row extends { id: string }>(
  id: string,
  rows: readonly Row[],
  parentOf: (row: Row) => string,
): { chain: Row[]; incomplete: boolean } {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const chain: Row[] = []
  const seen = new Set<string>()
  let currentId = id.trim()
  while (currentId && !seen.has(currentId)) {
    const row = byId.get(currentId)
    if (!row) return { chain, incomplete: true }
    seen.add(currentId)
    chain.push(row)
    currentId = parentOf(row).trim()
  }
  return { chain, incomplete: false }
}

/** A2: the deepest a self-parenting chain may go, counting the top-level row as level 1. */
export const maxParentDepth = 10

export type ParentChainProblem = { id: string; problem: 'cycle' | 'too-deep'; depth: number }

/**
 * What the write path refuses but a sync merge or a hand edit can still leave (A2): each row that
 * is a member of a parent cycle (its own parent included), and each row whose chain up to a
 * top-level row (or the highest row present) is deeper than `maxParentDepth`. A row below a cycle
 * is neither. Rows in input order.
 */
export function parentChainProblems<Row extends { id: string }>(rows: readonly Row[], parentOf: (row: Row) => string): ParentChainProblem[] {
  const parentById = new Map(rows.map((row) => [row.id, parentOf(row).trim()]))
  const problems: ParentChainProblem[] = []
  for (const row of rows) {
    const seen = new Set([row.id])
    let depth = 1
    let parentId = parentById.get(row.id) ?? ''
    let cycle = false
    while (parentId && parentById.has(parentId)) {
      if (parentId === row.id) { cycle = true; break }
      if (seen.has(parentId)) break // a cycle above this row, which it is not a member of
      seen.add(parentId)
      depth += 1
      parentId = parentById.get(parentId) ?? ''
    }
    const reachedTop = !parentId || !parentById.has(parentId)
    if (cycle) problems.push({ id: row.id, problem: 'cycle', depth })
    else if (reachedTop && depth > maxParentDepth) problems.push({ id: row.id, problem: 'too-deep', depth })
  }
  return problems
}
