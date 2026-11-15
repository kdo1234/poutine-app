import { previewItemAllowed } from '../domain/ruleAdapters'
import type { DockListItem } from './types'
import type { ObjectKind, NoteRecord, PaperRecord, ProjectRecord, TaskRecord, TranscriptRecord } from '../domain/types'
import type { RelatedPreviewContext } from './types'
import type { WorkspaceIndexSearchRow } from '../services/sqliteIndex'
import type { SourceListRow, NoteListRow, PaperListRow, PersonListRow, ProjectListRow, TranscriptListRow } from '../services/readModel'
import { objectListChatPreviewTextMetaEntries, objectListDocumentPreviewTextMetaEntries, objectListNotePreviewTextMetaEntries, objectListOwnerPersonPreviewMetaEntries, objectListPaperPreviewTextMetaEntries, objectListPaperRecordPreviewMetaEntries, objectListParticipantPreviewMetaEntries, objectListParticipantPreviewResolvedMetaEntries, objectListPersonPreviewMetaEntries, objectListPersonRolePreviewMetaEntries, objectListPersonRolePreviewResolvedMetaEntries, objectListProjectMemberPreviewMetaEntries, objectListProjectMemberPreviewResolvedMetaEntries, objectListProjectPreviewMetaEntries, objectListTranscriptPreviewTextMetaEntries, searchResultMetaEntriesForKind, searchResultMetaLabelForKind, searchResultTitleLabelForKind } from '../domain/objectListConfig'
import { sourceTypeLabel } from './sourcePanelModel'
import type { VaultChatMetadata } from '../services/chatVault'
import { configuredCountMetaItems, configuredTextMetaItems, personReferenceMetaItems, pinnedListMetaItems } from './listMetaItemRenderers'
import { listProjectReferenceLabelResolver, listTaskReferenceLabelResolver } from './listReferenceResolvers'
import type { ObjectReferenceResolutionSource } from './objectReferenceResolution'
import { listProjectPreviewReadModelCounts } from './listReferenceCounts'
import { listPaperRecordPreviewRelationshipCounts } from './listRelationshipCounts'
import { bodyTextLength } from '../domain/references'
import { rowRecordBodyLength } from '../services/readModel/partialRowRecords'
import { tagMetaItems } from '../domain/objectDockModel'
import { sourceFromChatLabel } from '../domain/sourceChatChip'

function previewEntries<T extends { config: { id: string } }>(kind: ObjectKind, record: object, entries: readonly T[]): T[] {
  const fields = record as Record<string, unknown>
  return entries.filter((entry) => previewItemAllowed(kind, fields, entry.config.id))
}

function showPreview(kind: ObjectKind, record: object, id: string) {
  return previewItemAllowed(kind, record as Record<string, unknown>, id)
}

export interface ListMetaDeps {
  projectRecords: ProjectRecord[]
  projectById: Map<string, ProjectRecord>
  tasks: TaskRecord[]
  vaultSettings: { currentUserId?: string }
  /** The render-time read-model view (READ-7): previews, labels and counts read through it. */
  readModel: ObjectReferenceResolutionSource
  personReferenceLabel: (value: string) => string
  previewPersonNames: (ids: readonly string[], limit?: number) => string[]
  previewPersonRefs: (ids: readonly string[], limit?: number) => Array<{ id: string; label: string }>
}

export function personListRowMetaItems(row: PersonListRow): DockListItem['metaItems'] {
  const preview = objectListPersonPreviewMetaEntries({
    tasks: row.taskCount ?? 0,
    projects: row.projectCount ?? 0,
    transcripts: row.transcriptCount ?? 0,
  })
  return pinnedListMetaItems(showPreview('person', row, 'pinned') ? row.pinned : false, configuredCountMetaItems(preview.countEntries))
}

export function projectListMetaItems(projectId: string, d: ListMetaDeps, options: { hiddenPreviewContext?: RelatedPreviewContext } = {}): DockListItem['metaItems'] {
  const project = d.projectById.get(projectId)
  const resolveParentProjectLabel = listProjectReferenceLabelResolver(d.readModel, d.projectRecords)
  const preview = objectListProjectPreviewMetaEntries({
    parentProjectId: project?.parentProjectId,
    resolveParentProjectLabel,
    context: options.hiddenPreviewContext,
    counts: listProjectPreviewReadModelCounts(d.readModel, projectId),
  })
  const projectFields = project ?? {}
  return pinnedListMetaItems(
    showPreview('project', projectFields, 'pinned') ? project?.pinned : false,
    showPreview('project', projectFields, 'owner') ? personReferenceMetaItems(objectListOwnerPersonPreviewMetaEntries({
      ownerId: project?.ownerId,
      currentUserId: d.vaultSettings.currentUserId,
      context: options.hiddenPreviewContext,
      resolve: d.personReferenceLabel,
    })) : [],
    showPreview('project', projectFields, 'participants') ? personReferenceMetaItems(objectListProjectMemberPreviewResolvedMetaEntries(project?.members ?? [], options.hiddenPreviewContext, project?.ownerId, d.previewPersonRefs)) : [],
    configuredTextMetaItems(previewEntries('project', projectFields, preview.textEntries)),
    configuredCountMetaItems(preview.countEntries),
  )
}

export function projectListRowMetaItems(row: ProjectListRow, options: { currentUserId?: string; hiddenPreviewContext?: RelatedPreviewContext } = {}): DockListItem['metaItems'] {
  const preview = objectListProjectPreviewMetaEntries({
    parentProjectLabel: row.parentProject?.name,
    parentProjectId: row.parentProjectId,
    context: options.hiddenPreviewContext,
    counts: {
      tasks: row.taskCount ?? 0,
      subtasks: row.openSubtaskCount ?? 0,
      subprojects: row.subprojectCount ?? 0,
      transcripts: row.transcriptCount ?? 0,
    },
  })
  return pinnedListMetaItems(
    showPreview('project', row, 'pinned') ? row.pinned : false,
    showPreview('project', row, 'owner') ? personReferenceMetaItems(objectListOwnerPersonPreviewMetaEntries({
      ownerId: row.ownerId,
      label: row.owner?.name ?? '',
      currentUserId: options.currentUserId,
      context: options.hiddenPreviewContext,
    })) : [],
    showPreview('project', row, 'participants') ? personReferenceMetaItems(objectListProjectMemberPreviewMetaEntries(row.members, options.hiddenPreviewContext, row.ownerId)) : [],
    configuredTextMetaItems(previewEntries('project', row, preview.textEntries)),
    configuredCountMetaItems(preview.countEntries),
  )
}

export function transcriptListRowMetaItems(row: TranscriptListRow, options: { includeDate?: boolean; hiddenPreviewContext?: RelatedPreviewContext } = {}): DockListItem['metaItems'] {
  return pinnedListMetaItems(
    showPreview('transcript', row, 'pinned') ? row.pinned : false,
    configuredTextMetaItems(previewEntries('transcript', row, objectListTranscriptPreviewTextMetaEntries({
      date: row.date,
      createdAt: row.createdAt,
      transcriptLength: row.bodyLength,
      includeDate: options.includeDate,
    }))),
    showPreview('transcript', row, 'participants') ? personReferenceMetaItems(objectListParticipantPreviewMetaEntries(row.participants, options.hiddenPreviewContext)) : [],
  )
}

/** A transcript record's text length: a row-built record's body is the excerpt, so its row's length counts (PF2). */
function recordTranscriptLength(record: Pick<TranscriptRecord, 'transcript'>) {
  return rowRecordBodyLength(record) ?? bodyTextLength(record.transcript)
}

export function transcriptRecordPreviewMetaItems(record: Pick<TranscriptRecord, 'pinned' | 'date' | 'createdAt' | 'participants' | 'transcript'>, d: Pick<ListMetaDeps, 'previewPersonRefs'>, options: { includeDate?: boolean; hiddenPreviewContext?: RelatedPreviewContext } = {}): DockListItem['metaItems'] {
  return pinnedListMetaItems(
    showPreview('transcript', record, 'pinned') ? record.pinned : false,
    configuredTextMetaItems(previewEntries('transcript', record, objectListTranscriptPreviewTextMetaEntries({
      date: record.date,
      createdAt: record.createdAt,
      transcriptLength: recordTranscriptLength(record),
      includeDate: options.includeDate,
    }))),
    showPreview('transcript', record, 'participants') ? personReferenceMetaItems(objectListParticipantPreviewResolvedMetaEntries(record.participants, options.hiddenPreviewContext, d.previewPersonRefs)) : [],
  )
}

export function paperListRowMetaItems(row: PaperListRow, options: { hiddenPreviewContext?: RelatedPreviewContext } = {}): DockListItem['metaItems'] {
  return pinnedListMetaItems(
    showPreview('paper', row, 'pinned') ? row.pinned : false,
    configuredTextMetaItems(previewEntries('paper', row, objectListPaperPreviewTextMetaEntries({
      date: row.date,
      projectLabel: row.project?.name,
      projectId: row.projectId,
      taskLabel: row.task?.name,
      taskId: row.taskId,
      context: options.hiddenPreviewContext,
    }))),
    showPreview('paper', row, 'participants') ? personReferenceMetaItems(objectListParticipantPreviewMetaEntries(row.participants, options.hiddenPreviewContext)) : [],
  )
}

export function paperRecordPreviewMetaItems(record: PaperRecord): DockListItem['metaItems'] {
  const preview = objectListPaperRecordPreviewMetaEntries({
    date: record.date,
    counts: listPaperRecordPreviewRelationshipCounts(record),
  })
  return pinnedListMetaItems(
    showPreview('paper', record, 'pinned') ? record.pinned : false,
    configuredTextMetaItems(previewEntries('paper', record, preview.textEntries)),
    configuredCountMetaItems(preview.countEntries),
  )
}

/** `chatTitle` is the title of the chat in `row.chatId`, read through the read model by the caller (READ-1). */
export function sourceListRowMetaItems(row: SourceListRow, chatTitle?: string): DockListItem['metaItems'] {
  return pinnedListMetaItems(row.pinned, configuredTextMetaItems(objectListDocumentPreviewTextMetaEntries({
    mediaType: sourceTypeLabel(row.mediaType),
    originalFileName: row.originalFileName,
    canonicalUri: row.canonicalUri,
    uri: row.uri,
    fromChat: row.chatId ? sourceFromChatLabel(chatTitle) : undefined,
  })))
}

export function chatPreviewMetaItems(metadata?: Pick<VaultChatMetadata, 'pinned' | 'updatedAt' | 'messageCount' | 'projectId'>, preview?: string, projectLabel?: string): DockListItem['metaItems'] {
  return pinnedListMetaItems(
    metadata?.pinned,
    configuredTextMetaItems(objectListChatPreviewTextMetaEntries({
      updatedAt: metadata?.updatedAt,
      projectLabel,
      messageCount: metadata?.messageCount,
      preview,
    })),
  )
}

export function searchResultRowTitle(row: Pick<WorkspaceIndexSearchRow, 'kind' | 'title' | 'id'>) {
  return searchResultTitleLabelForKind(row)
}

export function searchResultRowMeta(row: Pick<WorkspaceIndexSearchRow, 'kind' | 'meta'>) {
  return searchResultMetaLabelForKind(row)
}

export function searchResultRowMetaItems(row: Pick<WorkspaceIndexSearchRow, 'kind' | 'meta'>): DockListItem['metaItems'] {
  return configuredTextMetaItems(searchResultMetaEntriesForKind(row))
}

export function noteListMetaItems(note: NoteRecord, d: Pick<ListMetaDeps, 'tasks' | 'previewPersonRefs'> & Partial<Pick<ListMetaDeps, 'readModel'>>, options: { hiddenPreviewContext?: RelatedPreviewContext } = {}): DockListItem['metaItems'] {
  const resolveTaskLabel = listTaskReferenceLabelResolver(d.readModel, d.tasks)
  return pinnedListMetaItems(
    showPreview('note', note, 'pinned') ? note.pinned : false,
    configuredTextMetaItems(previewEntries('note', note, objectListNotePreviewTextMetaEntries({
      taskId: note.taskId,
      resolveTaskLabel,
      updatedAt: note.updatedAt,
      context: options.hiddenPreviewContext,
    }))),
    showPreview('note', note, 'people') ? personReferenceMetaItems(objectListPersonRolePreviewResolvedMetaEntries(note.people, options.hiddenPreviewContext, d.previewPersonRefs)) : [],
    showPreview('note', note, 'tags') ? tagMetaItems(note.tags) : [],
  )
}

export function noteListRowMetaItems(row: NoteListRow, options: { hiddenPreviewContext?: RelatedPreviewContext } = {}): DockListItem['metaItems'] {
  return pinnedListMetaItems(
    showPreview('note', row, 'pinned') ? row.pinned : false,
    configuredTextMetaItems(previewEntries('note', row, objectListNotePreviewTextMetaEntries({
      taskLabel: row.task?.name,
      taskId: row.taskId,
      updatedAt: row.updatedAt,
      context: options.hiddenPreviewContext,
    }))),
    showPreview('note', row, 'people') ? personReferenceMetaItems(objectListPersonRolePreviewMetaEntries(row.people, options.hiddenPreviewContext)) : [],
    showPreview('note', row, 'tags') ? tagMetaItems(row.tags) : [],
  )
}

/**
 * Bundles per-kind listMeta helpers with shared deps closure.
 */
export function makeListMetaHelpers(deps: ListMetaDeps) {
  return {
    projectListMetaItems: (projectId: string, opts: { hiddenPreviewContext?: RelatedPreviewContext } = {}) => projectListMetaItems(projectId, deps, opts),
    noteListMetaItems: (note: NoteRecord, opts: { hiddenPreviewContext?: RelatedPreviewContext } = {}) => noteListMetaItems(note, deps, opts),
  }
}
