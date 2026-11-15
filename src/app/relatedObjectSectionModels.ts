import type { RelatedObjectSectionModel } from '../components/ObjectPanelShared'
import type { RelatedPreviewContext } from './types'
import type { ObjectKindRelatedSectionConfig as RelatedSectionConfig } from '../domain/objectKindConfig'
import type { NoteRecord, ObjectKind, ProjectRecord, TaskRecord, TranscriptRecord } from '../domain/types'
import type { ReadModelListRow, TaskListRow } from '../services/readModel'

type RelatedSectionRecords = ReadonlyArray<TaskRecord | NoteRecord | ProjectRecord | TranscriptRecord>

export type RelatedSectionModelInput = {
  relatedKind?: ObjectKind
  config: RelatedSectionConfig
  label: string
  heading: string
  records: RelatedSectionRecords
  taskRows?: ReadonlyArray<TaskListRow>
  rows?: ReadonlyArray<ReadModelListRow<ObjectKind>>
  total?: number
  hiddenPreviewContext?: RelatedPreviewContext
  compactHeader?: boolean
  showCount?: boolean
  className?: string
  emptyLabel?: string
  action?: RelatedObjectSectionModel['action']
  filter?: RelatedObjectSectionModel['filter']
}

export function relatedObjectSectionModel(input: RelatedSectionModelInput): RelatedObjectSectionModel {
  const activeRecords = input.records.filter((record) => record.archived !== true)
  return {
    relatedKind: input.relatedKind ?? input.config.relatedKind,
    config: input.config,
    label: input.label,
    heading: input.heading,
    records: activeRecords,
    taskRows: input.taskRows,
    rows: input.rows,
    total: input.total ?? activeRecords.length,
    hiddenPreviewContext: input.hiddenPreviewContext,
    compactHeader: input.compactHeader,
    showCount: input.showCount,
    className: input.className,
    emptyLabel: input.emptyLabel,
    action: input.action,
    filter: input.filter,
  }
}

export function relatedSectionConfigFor(configs: readonly RelatedSectionConfig[], relatedKind: ObjectKind): RelatedSectionConfig {
  const config = configs.find((item) => item.relatedKind === relatedKind)
  if (!config) throw new Error(`Missing related-section config for ${relatedKind}.`)
  return config
}
