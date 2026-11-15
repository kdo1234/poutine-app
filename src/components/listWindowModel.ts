/** The rows a windowed list renders: indices start (inclusive) to end (exclusive). */
export type ListWindowRange = {
  start: number
  end: number
}

/**
 * Which rows render while the viewport has no measurable height yet (the first layout pass, or a
 * transient 0-height pass): the first `rows` of a list read from the top, the last `rows` of a list
 * anchored at the bottom (a chat). Rendering every row of a long list at once spikes memory.
 */
export type UnmeasuredRows = { from: 'head' | 'tail'; rows: number }

function lowerBound(values: readonly number[], target: number) {
  let low = 0
  let high = values.length - 1
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if ((values[mid] ?? 0) < target) low = mid + 1
    else high = mid
  }
  return low
}

/**
 * Each row's top offset in a list of `keys`: a measured height where `heights` has one, else the
 * estimate, plus `gap` between rows. The array has `keys.length + 1` entries; the last is the offset
 * just past the last row and its gap.
 */
export function rowStarts(keys: readonly string[], heights: ReadonlyMap<string, number>, estimateRowHeight: number, gap = 0): number[] {
  const starts: number[] = []
  let top = 0
  for (const key of keys) {
    starts.push(top)
    top += (heights.get(key) ?? estimateRowHeight) + gap
  }
  starts.push(top)
  return starts
}

/** The rows that cover the viewport, plus `overscan` rows on each side. */
export function windowRange(options: {
  starts: readonly number[]
  count: number
  scrollTop: number
  viewportHeight: number
  overscan: number
  unmeasured: UnmeasuredRows
}): ListWindowRange {
  const count = Math.max(0, options.count)
  if (count === 0) return { start: 0, end: 0 }
  if (!Number.isFinite(options.viewportHeight) || options.viewportHeight <= 0) {
    const rows = Math.max(0, options.unmeasured.rows)
    return options.unmeasured.from === 'tail'
      ? { start: Math.max(0, count - rows), end: count }
      : { start: 0, end: Math.min(count, rows) }
  }
  const overscan = Math.max(0, options.overscan)
  const start = Math.max(0, lowerBound(options.starts, options.scrollTop) - overscan)
  const end = Math.min(count, lowerBound(options.starts, options.scrollTop + options.viewportHeight) + overscan + 1)
  return { start: Math.min(start, count), end: Math.max(Math.min(start, count), end) }
}

/**
 * The scrollTop that keeps the visible rows still when a row above the viewport changes height
 * (measured for the first time, or re-measured): the content below it moves by the change.
 */
export function adjustedScrollTopForMeasuredHeightChange(options: {
  currentScrollTop: number
  rowTop: number
  previousHeight: number
  nextHeight: number
}) {
  const delta = options.nextHeight - options.previousHeight
  if (Math.abs(delta) < 1) return options.currentScrollTop
  if (options.rowTop >= options.currentScrollTop) return options.currentScrollTop
  return Math.max(0, options.currentScrollTop + delta)
}

/**
 * The rows a window renders: the range plus the pinned rows outside it (the focused row, a row about
 * to take focus), in list order. A pinned row stays mounted where it belongs, so focus never falls to
 * the page body when its row scrolls out of view.
 */
export function renderedRowIndexes(range: ListWindowRange, pinned: readonly number[]): number[] {
  const inRange = Array.from({ length: Math.max(0, range.end - range.start) }, (_, offset) => range.start + offset)
  const before = pinned.filter((index) => index < range.start)
  const after = pinned.filter((index) => index >= range.end)
  return [...before, ...inRange, ...after]
}

export type ListWindowSegment = { kind: 'row'; index: number } | { kind: 'spacer'; key: string; height: number }

/**
 * A spacer-laid list's children: the rendered rows, with one spacer for each run of rows not rendered
 * (the space they stand for, less the gap the spacer's own grid slot adds).
 */
export function listWindowSegments(options: { rendered: readonly number[]; starts: readonly number[]; totalHeight: number; gap: number; count: number }): ListWindowSegment[] {
  const { rendered, starts, totalHeight, gap, count } = options
  const segments: ListWindowSegment[] = []
  let next = 0
  for (const index of rendered) {
    if (index > next) {
      const height = Math.max(0, (starts[index] ?? 0) - (starts[next] ?? 0) - gap)
      if (height > 0) segments.push({ kind: 'spacer', key: `spacer-${next}`, height })
    }
    segments.push({ kind: 'row', index })
    next = index + 1
  }
  if (rendered.length > 0 && next < count) {
    const height = Math.max(0, totalHeight - (starts[next] ?? totalHeight) - gap)
    if (height > 0) segments.push({ kind: 'spacer', key: `spacer-${next}`, height })
  }
  return segments
}
