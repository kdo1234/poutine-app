import type { SetStateAction } from 'react'
import type { ObjectKind } from '../../domain/types'

export type RelatedFiltersViewingKind = ObjectKind | 'paper'
export type RelatedFiltersRelatedKind = ObjectKind

export interface RelatedFiltersApi {
  get: (viewingKind: RelatedFiltersViewingKind, relatedKind: RelatedFiltersRelatedKind) => Record<string, string>
  set: (
    viewingKind: RelatedFiltersViewingKind,
    relatedKind: RelatedFiltersRelatedKind,
    updater: SetStateAction<Record<string, string>>,
  ) => void
}
