export const defaultVirtualizedDockListEstimateRowHeight = 76
export const defaultVirtualizedDockListOverscan = 8
/** A dock list of at most this many rows renders them all; a longer one renders this many until it is measured. */
export const fallbackVirtualizedDockListInitialRows = 48

/** A dock row as the project tree's keyboard moves see it: `project` is a tree node (a row with `projectTree`). */
export type ProjectTreeRow = { key: string; project: boolean; level: number }

/**
 * The project-tree row an arrow key moves to from `currentKey`, read from the list's rows rather than
 * the DOM (a windowed list does not mount rows far out of view): the next or previous project row,
 * or the nearest project row above at a shallower level (the parent). Null when there is none.
 */
export function projectTreeTargetKey(rows: readonly ProjectTreeRow[], currentKey: string, move: 'next' | 'previous' | 'parent'): string | null {
  const projects = rows.filter((row) => row.project)
  const index = projects.findIndex((row) => row.key === currentKey)
  if (index < 0) return null
  if (move === 'next') return projects[index + 1]?.key ?? null
  if (move === 'previous') return projects[index - 1]?.key ?? null
  const level = projects[index]?.level ?? 0
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const row = projects[cursor]
    if (row && row.level < level) return row.key
  }
  return null
}
