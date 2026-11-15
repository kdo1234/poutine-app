import type { ParentAssignmentCheck } from '../domain/referenceResolution'
import { indexNotReadyToCheckParentMessage } from '../services/readModel/readFailures'
import { inboxProjectId, isInboxProjectId } from '../domain/inboxProject'
import { maxParentDepth, selfParentChain, shapeTree, type ShapedTreeRow } from '../domain/selfParentTree'
import { unknownScalarText } from '../domain/unknownText'
import type { ProjectRecord } from '../domain/types'

export const projectTreeIndentCap = 4

export type ProjectBreadcrumbSegment = { id: string; name: string }

/**
 * Root-first chain ending at `leafId`. Records may arrive in any order.
 * Stops at a missing id or a parent cycle. An unknown leaf yields [].
 */
export function projectBreadcrumbChain(
  leafId: string,
  records: readonly Pick<ProjectRecord, 'id' | 'name' | 'parentProjectId'>[],
): ProjectBreadcrumbSegment[] {
  // The tree owner walks parents. This is the root-first {id, name} view of that chain.
  return selfParentChain(leafId, records, (record) => record.parentProjectId ?? '')
    .chain
    .slice()
    .reverse()
    .map((record) => ({ id: record.id, name: record.name }))
}

/**
 * Indexes to hide when `slots` segments do not fit. Middles go first
 * (center, then outward). The current project (the last index) stays.
 * The root is hidden only after every middle is gone.
 */
export function breadcrumbMiddleHiddenIndexes(length: number, slots: number): number[] {
  if (length <= 1 || slots <= 0) return []
  const middles: number[] = []
  for (let index = 1; index <= length - 2; index += 1) middles.push(index)
  const priority = centerOut(middles)
  if (length > 1) priority.push(0)
  const hidden = priority.slice(0, Math.min(slots, length - 1))
  return hidden.sort((left, right) => left - right)
}

function centerOut(indexes: readonly number[]): number[] {
  if (indexes.length === 0) return []
  const mid = Math.floor((indexes.length - 1) / 2)
  const order: number[] = []
  function take(position: number) {
    const value = indexes[position]
    if (value !== undefined) order.push(value)
  }
  take(mid)
  for (let step = 1; order.length < indexes.length; step += 1) {
    if (mid + step < indexes.length) take(mid + step)
    if (mid - step >= 0) take(mid - step)
  }
  return order
}

export type ProjectMoveTargetInput = {
  sourceId: string
  /** Empty string is top level. */
  targetId: string
  sourceLocked: boolean
  /** True when the target record is a system project (Inbox included when the record says so). */
  targetLocked: boolean
  parentCheck: ParentAssignmentCheck
  /** Ancestors of the target. Null when the list is not loaded: the move is refused as not ready. */
  targetAncestorCount: number | null
}

/** Why a project cannot move under `targetId`. Empty when the move is allowed. */
export function projectMoveTargetReason(input: ProjectMoveTargetInput): string {
  if (input.sourceLocked) return 'A system project cannot be moved.'
  const targetId = input.targetId.trim()
  const sourceId = input.sourceId.trim()
  if (!targetId) return ''
  if (targetId === sourceId) return 'A project cannot move under itself.'
  if (isInboxProjectId(targetId)) return 'Cannot move a project under Inbox.'
  if (input.targetLocked) return 'Cannot move a project under a system project.'
  if (input.parentCheck === 'cycle') return 'That project is inside this one.'
  if (input.parentCheck === 'unknown') return indexNotReadyToCheckParentMessage
  if (input.targetAncestorCount === null) return indexNotReadyToCheckParentMessage
  if (input.targetAncestorCount + 2 > maxParentDepth) {
    return 'That would be deeper than 10 projects.'
  }
  return ''
}

/** Why a row cannot be a drop target. Fail closed when the target record was not read. */
export function projectDropTargetReason(target: { id: string; system?: boolean } | null | undefined): string {
  if (!target?.id) return indexNotReadyToCheckParentMessage
  if (isInboxProjectId(target.id) || target.id === inboxProjectId) return 'Cannot move a project under Inbox.'
  if (target.system) return 'Cannot move a project under a system project.'
  return ''
}

export function draftedProjectParentId(
  row: { id: string; parentProjectId?: string | null },
  draftField: (key: string, field: string, fallback: unknown) => unknown,
): string {
  return unknownScalarText(draftField(row.id, 'parent', row.parentProjectId ?? ''))
}

/**
 * One tree per vault (A1 shapeTree). Rows without a vault id share one group.
 * Sibling order is `compareSiblings`, or numeric id order when that is omitted.
 */
export function projectRowsAsTree<Row extends { id: string; vaultId?: string }>(
  rows: readonly Row[],
  parentOf: (row: Row) => string,
  compareSiblings?: (left: Row, right: Row) => number,
): Array<ShapedTreeRow<Row>> {
  const groups = new Map<string, Row[]>()
  for (const row of rows) {
    const key = row.vaultId ?? ''
    const list = groups.get(key)
    if (list) list.push(row)
    else groups.set(key, [row])
  }
  const shaped: Array<ShapedTreeRow<Row>> = []
  for (const group of groups.values()) shaped.push(...shapeTree(group, parentOf, (row) => row.id, compareSiblings))
  return shaped
}

export type VisibleProjectTreeRow<Row> = ShapedTreeRow<Row> & { hasChildren: boolean }

/** Drops descendants of a collapsed row. The collapsed row stays, with hasChildren. */
export function visibleProjectTreeRows<Row extends { id: string }>(
  shaped: readonly ShapedTreeRow<Row>[],
  collapsed: ReadonlySet<string>,
): Array<VisibleProjectTreeRow<Row>> {
  const visible: Array<VisibleProjectTreeRow<Row>> = []
  let collapseLevel: number | null = null
  for (let index = 0; index < shaped.length; index += 1) {
    const item = shaped[index]
    if (!item) continue
    if (collapseLevel !== null && item.level > collapseLevel) continue
    collapseLevel = null
    const next = shaped[index + 1]
    const hasChildren = Boolean(next && next.level > item.level)
    visible.push({ ...item, hasChildren })
    if (hasChildren && collapsed.has(item.row.id)) collapseLevel = item.level
  }
  return visible
}

/** parentProject chips, and owner/member chips that repeat the parent row, leave the tree. */
export function projectTreeMetaKept(
  item: { id?: string; personId?: string },
  parent: { ownerId?: string | null; members?: ReadonlyArray<{ id: string }> } | undefined,
): boolean {
  if (item.id === 'parentProject') return false
  if (!item.personId || !parent) return true
  if (parent.ownerId && item.personId === parent.ownerId) return false
  if (parent.members?.some((member) => member.id === item.personId)) return false
  return true
}
