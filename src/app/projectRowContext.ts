import { maxParentDepth, type ParentChainProblem, type SelfParentTreeMarker } from '../domain/selfParentTree'
import type { ProjectListRow } from '../services/readModel'

/**
 * The muted context line under a project row (A9): where the project sits ("Acme › Website"),
 * from the read model's ancestor path, so a search hit or a row whose parent is filtered out never
 * poses as a top-level project. A row in a parent cycle says so; a parent that is gone says so.
 */
export function projectRowContext(row: ProjectListRow, marker?: SelfParentTreeMarker, chainProblem?: ParentChainProblem['problem']): string | undefined {
  const problem = projectParentProblem(row, marker, chainProblem)
  if (problem === 'cycle') return 'In a parent cycle: change this project’s parent'
  if (problem === 'too-deep') return `Nested deeper than ${maxParentDepth}: change this project’s parent`
  const path = row.ancestorPath ?? []
  if (path.length > 0) return path.join(' › ')
  if (marker === 'orphan' || (row.parentProjectId && row.parentProject?.exists === false)) return 'Parent project missing'
  return undefined
}

/**
 * What is wrong with a project row's parent chain (A2), which the write path refuses but a merge
 * or a hand edit can leave: a member of a parent cycle (the tree's `cycle` marker, or
 * `parentChainProblems` over the listed rows), or a project nested deeper than `maxParentDepth`
 * (by those rows or by its ancestor path). The row then gets "Fix parent".
 */
export function projectParentProblem(row: ProjectListRow, marker?: SelfParentTreeMarker, chainProblem?: ParentChainProblem['problem']): ParentChainProblem['problem'] | undefined {
  if (marker === 'cycle' || chainProblem === 'cycle') return 'cycle'
  if (chainProblem === 'too-deep' || (row.ancestorPath?.length ?? 0) + 1 > maxParentDepth) return 'too-deep'
  return undefined
}
