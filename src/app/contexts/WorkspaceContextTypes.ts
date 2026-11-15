/**
 * The WorkspaceContext value contract (CH15): the Api types live here so the hooks
 * module and consumers import them without importing the provider module.
 */
import type { Dispatch, SetStateAction } from 'react'
import type { ObjectRepository } from '../../services/objectRepository'
import type { ReindexStatus } from '../types'
import type { RelatedFiltersApi } from './relatedFiltersTypes'

/**
 * The workspace services panels use. The vault index is not here: the device index owner
 * holds and writes it (READ-6), and reads go through the read-model client and hooks
 * (src/app/readModel/, READ-7).
 */
export interface WorkspaceApi {
  objectRepository: ObjectRepository
  reindexStatus: ReindexStatus
  setReindexStatus: Dispatch<SetStateAction<ReindexStatus>>

  // Delete confirmation helper
  confirmDelete: (label: string) => Promise<boolean>

  /** A5: 0 is "Move children up". Cancel is null. */
  offerMoveProjectChildren: (name: string) => Promise<number | null>

  /** A5: 0 is "This", 1 is "Whole subtree". Cancel is null. */
  offerArchiveScope: () => Promise<number | null>

  // Server connection error surfacer (an app-error notice)
  showServerConnectionError: (error: unknown) => void

  // Per-panel related filter state (collapsed from 13 useState slots)
  relatedFilters: RelatedFiltersApi

  expandedTextareas: Record<string, boolean>
  setExpandedTextareas: Dispatch<SetStateAction<Record<string, boolean>>>
}
