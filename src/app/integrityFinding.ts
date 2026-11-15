import type { ObjectKind } from '../domain/types'

/** A local integrity result. Split out so paper-row checks do not import the report runner. */
export type IntegritySeverity = 'error' | 'warning' | 'info'

export type IntegrityCategory =
  | 'missing-reference'
  | 'orphaned-page-row'
  | 'invalid-toml'
  | 'unindexed-file'
  | 'dirty-git'
  | 'duplicate-id'
  | 'broken-asset'
  | 'parent-cycle'
  | 'parent-depth'

export type IntegrityFinding = {
  id: string
  category: IntegrityCategory
  severity: IntegritySeverity
  title: string
  detail: string
  path?: string
  objectId?: string
  objectKind?: ObjectKind
}
