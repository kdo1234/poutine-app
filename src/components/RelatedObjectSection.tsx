import type { ReactNode } from 'react'
import type { RelatedSectionRenderOptions } from '../app/contexts/PanelHelpersContextTypes'
import { usePanelKit } from '../app/contexts/PanelHelpersContextHooks'
import type { ObjectKind } from '../domain/types'
import type { ObjectKindRelatedSectionConfig as RelatedSectionConfig } from '../domain/objectKindConfig'

export interface RelatedObjectSectionProps {
  /**
   * Required for symmetry with PeopleArrayField and Phase J — the parent's
   * kind/id are not consumed by the section directly today, but they pin the
   * call site to a specific panel context (useful for future per-panel
   * paginationKey scoping).
   */
  parentKind: ObjectKind
  parentId: string
  /** Static section config resolved from `objectKindRelatedSections(kind)`. */
  config: RelatedSectionConfig
  /** Per-render options (label/heading overrides, records, action, filter, …). */
  options: RelatedSectionRenderOptions
}

/**
 * Generic related-objects section that replaces the kind-specific
 * renderRelatedTasksSection / renderRelatedNotesSection /
 * renderRelatedProjectsSection / renderRelatedTranscriptsSection helpers.
 * Dispatches on `config.relatedKind` so the dock-item builder + default
 * heading/filter labels are picked up automatically.
 */
export function RelatedObjectSection({ parentKind, parentId, config, options }: RelatedObjectSectionProps): ReactNode {
  const { renderRelatedObjectsSection } = usePanelKit()
  return renderRelatedObjectsSection(config.relatedKind, {
    ...options,
    parentKind,
    parentId,
    filter: options.filter ? {
      ...options.filter,
      parentKind,
      parentId,
      relatedKind: config.relatedKind,
    } : undefined,
  })
}
