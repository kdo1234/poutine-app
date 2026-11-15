import { formatNumber } from '../domain/appLocale'
import { cardDisplayTitle } from '../domain/cards'
import { isObjectKind } from '../domain/objectKindConfig'
import { objectReferenceKindFromId } from '../domain/objectReferences'
import type { CardRecord } from '../domain/types'
import { formatLocalDate } from '../domain/dateDisplay'
import { readModelListQueryKinds, type ReadModelListKind } from '../services/readModel'
import { queryReadModelListRows, type ReadModelListQuerySource } from './readModelListRows'

/** A list-query kind can supply a live source title. Chat and day are not object list rows. */
function cardSourceListKind(kind: string | null | undefined): ReadModelListKind | null {
  if (!kind || !isObjectKind(kind) || !readModelListQueryKinds.includes(kind)) return null
  return kind
}

/** Live source title, or Missing when the read model has no such object. Loading keeps the id. */
export function cardSourcePresentation(sourceId: string | undefined, lookedUpTitle: string | null, loading: boolean): { title: string; missing: boolean } | null {
  if (!sourceId) return null
  if (loading) return { title: sourceId, missing: false }
  if (!lookedUpTitle) return { title: 'Missing', missing: true }
  return { title: lookedUpTitle, missing: false }
}

function rowText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** One list read for a card's source title (READ-1). Chat and day ids have no list row. */
export function cardSourceTitleLookup(readModel: ReadModelListQuerySource | null | undefined, sourceId: string | undefined): {
  kind: ReadModelListKind | null
  title: string | null
  loading: boolean
} {
  const kind = cardSourceListKind(sourceId ? objectReferenceKindFromId(sourceId) : null)
  if (!sourceId || !kind) return { kind: null, title: null, loading: false }
  const result = queryReadModelListRows(readModel, { kind, filters: { id: sourceId }, limit: 1 })
  const row = result.rows[0] as { name?: unknown; title?: unknown; front?: unknown } | undefined
  const lookedUp = rowText(row?.name) || rowText(row?.title) || rowText(row?.front) || (row ? 'Untitled' : '')
  return { kind, title: lookedUp || null, loading: Boolean(result.loading) }
}

export type CardPanelModel = { title: string }

export function cardPanelModel(record: CardRecord, deps: {
  draftField: <T>(id: string, field: string, fallback: T) => T
}): CardPanelModel {
  return { title: cardDisplayTitle({ id: record.id, front: String(deps.draftField(record.id, 'front', record.front) ?? '') }) }
}

/** Read-only FSRS state for the card panel. One scheduler, so the grid has no scheduler name and no ease. The source is the live link, not a second row. */
export function cardScheduleMetadataRows(record: CardRecord): Array<[string, string | undefined]> {
  return [
    ['Stability', record.fsrsStability ? `${formatNumber(record.fsrsStability, 1)} days` : undefined],
    ['Difficulty', record.fsrsDifficulty ? formatNumber(record.fsrsDifficulty, 1) : undefined],
    ['Interval', `${record.intervalDays} day${record.intervalDays === 1 ? '' : 's'}`],
    ['Repetitions', String(record.repetitions)],
    ['Lapses', record.lapses ? String(record.lapses) : undefined],
    ['Last reviewed', record.lastReviewedAt ? formatLocalDate(record.lastReviewedAt, 'dateTime') : undefined],
    ['Buried until', record.buriedUntil ? formatLocalDate(record.buriedUntil) : undefined],
  ]
}
