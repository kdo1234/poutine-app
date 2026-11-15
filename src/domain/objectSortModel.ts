export type SortDirection = 'asc' | 'desc'

export type PinnedRecord = {
  pinned?: boolean
}

export function applySortDirection(result: number, direction: SortDirection) {
  return direction === 'asc' ? result : -result
}

export function comparePinnedFirst(left: PinnedRecord, right: PinnedRecord) {
  if (Boolean(left.pinned) === Boolean(right.pinned)) return 0
  return left.pinned ? -1 : 1
}

export function compareBooleanFirst(left: boolean | undefined, right: boolean | undefined) {
  if (Boolean(left) === Boolean(right)) return 0
  return left ? -1 : 1
}
