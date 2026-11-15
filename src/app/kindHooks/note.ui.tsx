import { noteEditorState } from '../../domain/objectEditorState'
import { listRowItem } from '../../components/dockItem'
import { markdownExcerptAfterTitle, newNoteTitle, noteDisplayTitle } from '../../domain/references'
import { noteListRowMetaItems } from '../listMetaBuilders'
import { queryTaskReadModelRows } from '../taskReadModelRows'
import { noteMeta } from '../appHelpers'
import { recordWithDefaults } from '../../domain/newRecord'
import type { NoteRecord } from '../../domain/types'
import type { NoteListRow } from '../../services/readModel'
import { recordRuntimeBreadcrumb } from '../../services/runtimeDiagnostics'
import { calendarReadModelRowsById } from '../calendarReadModelRows'
import { queryNoteReadModelRows } from '../noteReadModelRows'
import { queryReadModelRows } from '../readModelListRows'
import { naturalSearchAnswer } from '../naturalSearchRowHelpers'
import { ArchiveFilter, ConfigSelectFilter, NoteReferenceFilterControls, NoteUpdatedDateFilterControls, SortDirectionFilter } from '../../components/listFilterParts'
import { defaultNoteListFilters, objectListSortOptionsForKind, relatedFilterControlEnabled, relatedNoteControlForField } from '../../domain/objectListConfig'
import { relatedNoteListFilters } from '../relatedListFilters'
import { unsavedNoteAutosaveReady } from '../workspacePanelDraft'
import type { LayerHooks } from './kindHooks'
import type { WorkspacePanelTitleDeps } from '../workspacePanelTitleDeps'

function noteRecordFromCalendarRow(row: NoteListRow): NoteRecord {
  return recordWithDefaults('note', {
    id: row.id,
    // A list row carries no body (PF2); the calendar entry shows the row's title.
    body: row.excerpt,
    people: row.people.map((person) => person.id),
    sequence: row.sequence,
    taskId: row.taskId,
    projectId: row.projectId,
    transcriptId: row.transcriptId,
    sourceId: typeof row.fields.sourceId === 'string' ? row.fields.sourceId : undefined,
    sourceChatId: typeof row.fields.sourceChatId === 'string' ? row.fields.sourceChatId : undefined,
    sourceChatMessageId: typeof row.fields.sourceChatMessageId === 'string' ? row.fields.sourceChatMessageId : undefined,
    sourcePaperId: typeof row.fields.sourcePaperId === 'string' ? row.fields.sourcePaperId : undefined,
    sourcePaperRowId: typeof row.fields.sourcePaperRowId === 'string' ? row.fields.sourcePaperRowId : undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    pinned: row.pinned,
    archived: row.archived,
  })
}

export const noteUiHooks = {
  unsavedAutosaveReady: (noteId, ctx) => {
    const draft = ctx.objectFieldDraftsRef.current[noteId]
    // The references a new note was opened with are the baseline: a body, or any change to them, is a touch.
    const { body: _body, ...references } = draft ?? {}
    const signature = JSON.stringify(references)
    const opened = ctx.openedNoteReferencesRef.current.get(noteId) ?? signature
    ctx.openedNoteReferencesRef.current.set(noteId, opened)
    return unsavedNoteAutosaveReady(draft) || signature !== opened
  },
  heldBackOnSaveAll: () => true,
  relatedDockItem: (note, options, hidden, ctx) => {
    const row = ((options.rows ?? []) as readonly NoteListRow[]).find((item) => item.id === note.id)
    if (!row) {
      // Synced but not indexed yet: the section leaves the note out and shows it once the read model has the row.
      recordRuntimeBreadcrumb({ category: 'related', event: 'related_note_row_missing', details: { noteId: note.id } })
      return null
    }
    return ctx.noteRowDockItem(row, {
      ...(options.reorderTaskId ? { reorderTaskId: options.reorderTaskId } : {}),
      ...hidden,
    })
  },
  calendarEntry: (row, ctx) => {
    const noteRow = ctx.rowsById.note.get(row.id)
    if (!noteRow) return null
    const note = noteRecordFromCalendarRow(noteRow)
    const taskLabel = noteRow.task?.exists ? noteRow.task.name : ''
    const personRefs = noteRow.people
      .filter((person) => person.exists)
      .map((person) => ({ id: person.id, label: person.name }))
    const personLabels = personRefs.map((person) => person.label)
    return {
      id: note.id,
      kind: row.kind,
      date: row.date,
      title: noteDisplayTitle(noteRow.title),
      meta: noteMeta(note, taskLabel, personLabels),
      metaItems: noteListRowMetaItems(noteRow),
      pinned: note.pinned,
      open: (mode) => ctx.openEntry(row.kind, note.id, mode),
    }
  },
  calendarRowsById: (rows, { view, limit }) => calendarReadModelRowsById(rows, 'note', (id) => queryNoteReadModelRows(view, {
    extraFilters: { id, archive: 'withArchived' },
    limit,
  }).rows),
  calendarOrder: () => 3,
  rowDockItem: (row, overrides, ctx) => {
    const fallbackTaskName = row.taskId && (!row.task?.exists || !row.task.name)
      ? queryTaskReadModelRows(ctx.readModel, {
        extraFilters: { id: row.taskId },
        filters: { archive: 'withArchived', status: 'all' },
        today: ctx.taskListToday,
        limit: 1,
      }).rows[0]?.name ?? ''
      : ''
    const taskName = row.task?.exists && row.task.name ? row.task.name : fallbackTaskName
    const rowWithTask = taskName && taskName !== row.task?.name
      ? { ...row, task: { id: row.taskId ?? '', name: taskName, exists: true } }
      : row
    return listRowItem({
      id: row.id,
      title: noteDisplayTitle(row.title),
      excerpt: markdownExcerptAfterTitle(row.excerpt),
      metaItems: noteListRowMetaItems(rowWithTask, { hiddenPreviewContext: overrides.hiddenPreviewContext }),
      kind: 'note',
      contextMenuState: ctx.contextMenuState(row),
      open: (id, mode) => ctx.openObjectKindPanel('note', id, mode),
    }, overrides)
  },
  listDockItems: (rows, ctx) => rows.map((row) => ctx.scoped(row, ctx.rowDockItem('note', row, { selected: row.id === (ctx.selectedObjectIds.note ?? '') }))),
  editorState: (note, { deps }) => noteEditorState(note, { noteRecords: deps.records.note, draftField: deps.draftField }),
  naturalSearch: () => ({
    priority: 2,
    pattern: /\b(notes?)\b/i,
    phrases: (remainder) => remainder.replace(/\babout\b/ig, ' '),
    rows: (parsed, input, { limit, offset }) => naturalSearchAnswer('note', queryReadModelRows(input.readModel, {
      kind: 'note',
      search: parsed.text,
      filters: { archive: input.archive },
      sort: [{ field: 'updatedAt', direction: input.direction === 'asc' ? 'asc' : 'desc' }],
      page: { limit, offset },
    })),
  }),
  relatedFilterControls: (ctx) => {
    const { relatedControls, relatedRecord, relatedParentId, updateRelated, listProjectOptions, listTaskOptions, listPersonOptions, listTranscriptOptions, projectSelectLabel, taskSelectLabel, personLabel, transcriptSelectLabel } = ctx
    const relatedNoteFilters = relatedRecord && relatedParentId ? relatedNoteListFilters(relatedRecord, relatedParentId) : defaultNoteListFilters
    return (
  
      <div className="object-list-controls" role="group" aria-label="Related note list filters">
        {relatedFilterControlEnabled(relatedControls, 'archive') ? <ArchiveFilter value={relatedNoteFilters.archive} ariaLabel="Related note archive filter" onChange={(value) => updateRelated({ archive: value })} /> : null}
        <NoteReferenceFilterControls
          ariaPrefix="Related note"
          filters={relatedNoteFilters}
          setFilter={(key, value) => {
            const control = relatedNoteControlForField(key)
            if (relatedFilterControlEnabled(relatedControls, control)) updateRelated({ [key]: value })
          }}
          listProjectOptions={listProjectOptions}
          listTaskOptions={listTaskOptions}
          listPersonOptions={listPersonOptions}
          listTranscriptOptions={listTranscriptOptions}
          projectSelectLabel={projectSelectLabel}
          taskSelectLabel={taskSelectLabel}
          personLabel={personLabel}
          transcriptSelectLabel={transcriptSelectLabel}
        />
        <NoteUpdatedDateFilterControls
          ariaPrefix="Related note"
          filters={relatedNoteFilters}
          setFilter={(key, value) => {
            const control = relatedNoteControlForField(key)
            if (relatedFilterControlEnabled(relatedControls, control)) updateRelated({ [key]: value })
          }}
        />
        {relatedFilterControlEnabled(relatedControls, 'sort') ? (
          <ConfigSelectFilter label="Sort" ariaLabel="Related note sort" value={relatedNoteFilters.sort} onChange={(value) => updateRelated({ sort: value })} options={objectListSortOptionsForKind('note')} />
        ) : null}
        {relatedFilterControlEnabled(relatedControls, 'direction') ? <SortDirectionFilter ariaLabel="Related note sort direction" value={relatedNoteFilters.direction} onChange={(value) => updateRelated({ direction: value })} /> : null}
      </div>
    )
  },
  dockRowDrag: (item, enabled, { dragDrop }) => {
    if (!item.reorderTaskId) return undefined
    const taskId = item.reorderTaskId
    return {
      reorderable: enabled,
      start: enabled ? (event) => dragDrop.beginNoteRowDrag(event, item.id, item.title) : undefined,
      over: (event) => dragDrop.dragNoteOverNote(event, item.id, taskId),
      leave: (event) => dragDrop.leaveNoteDropTarget(event, item.id),
      drop: (event) => dragDrop.dropNoteNearNote(event, item.id, taskId),
      dropTarget: false,
      // A note moves among its task's notes.
      keyboardMove: (items) => {
        const siblings = items.filter((row) => row.reorderTaskId === taskId).map((row) => row.id)
        return { moves: ['up', 'down'], onMove: (move) => dragDrop.moveNoteWithKeyboard(item.id, taskId, siblings, move) }
      },
    }
  },
} satisfies LayerHooks<'ui', 'note'>
export function notePanelTitle(objectId: string, _panel: object, deps: WorkspacePanelTitleDeps): string {
  const kind = 'note' as const
  const note = deps.notes.find((item) => item.id === objectId)
  const summary = deps.objectSummary?.(kind, objectId)
  const body = deps.draftField(objectId, 'body', note?.body ?? (summary?.kind === kind ? summary.title : '')) as string
  return noteDisplayTitle(body, newNoteTitle)
}

export function noteChatLabel(id: string, fallback: string, byId: { note: Map<string, { body?: string }> }): string {
  const note = byId.note.get(id)
  return note ? noteDisplayTitle(note.body, newNoteTitle) : fallback || newNoteTitle
}
