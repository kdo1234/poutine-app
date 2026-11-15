import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { referenceListDraftIds } from '../domain/referenceDraft'
import { referenceSearchesFor } from '../app/referenceOptionSearch'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { ObjectPanelRenderer } from './ObjectPanelRenderer'
import { fileBackedObjectHeaderActions } from './objectHeaderActionOptions'
import { FormFieldGrid } from './FormFieldGrid'
import { ActionIconButton } from './ActionIconButton'
import { ObjectSuggestionList } from './ObjectSuggestionList'
import { ObjectFormFields } from './ObjectFormFields'
import { kindFormDraft, kindFormErrors } from '../app/objectFormModel'
import { PanelSection, RelatedObjectSections, TranscriptRecorderStatus } from './ObjectPanelShared'
import { FlashcardExtractionSection } from './FlashcardExtractionSection'
import { objectPanelDefinition } from '../domain/objectPanelDefinitions'
import { objectSchemas, validateObjectFields } from '../domain/objectSchemas'
import { transcriptDisplayName } from '../domain/references'
import { readableTranscriptText } from '../domain/transcriptText'
import { objectKindRelatedSections } from '../domain/objectKindRelatedSections'
import { activeTaskSuggestions, formatTaskSuggestions, parseTaskSuggestionDraft } from '../eval/taskSuggestionParsing'
import { relatedObjectSectionModel, relatedSectionConfigFor } from '../app/relatedObjectSectionModels'
import type { WorkspacePanel } from '../app/types'
import { focusPanelOnPointerDown } from '../app/panelFocusEvents'
import { useReferences } from '../app/contexts/ReferencesContextHooks'
import { useVaultSettings } from '../app/contexts/VaultSettingsContextHooks'
import { useVaultRecords } from '../app/contexts/VaultRecordsHooks'
import { useRecordActions } from '../app/contexts/RecordActionsContextHooks'
import { draftChildrenField } from '../domain/draftFirst'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { useWorkspace } from '../app/contexts/WorkspaceContextHooks'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import { usePanelKit } from '../app/contexts/PanelHelpersContextHooks'
import { patchRelatedSearch, relatedNoteListFilters, relatedSearchValue, relatedTaskListFilters } from '../app/relatedListFilters'
import { queryTaskReadModelRows } from '../app/taskReadModelRows'
import { queryNoteReadModelRows } from '../app/noteReadModelRows'
import { objectRecordForIdFromReadModel, objectRecordsFromConfiguredReadModelRows, READ_MODEL_RELATED_LIST_LIMIT } from '../app/readModelListRows'
import { localDateKey } from '../app/uiText'
import { transcriptLiveStatusFor, transcriptTaskExtractionStatusFor } from '../app/transcriptionState'
import { selectTranscriptPanelModel } from '../app/transcriptPanelModel'
import { useTranscriptionRetry } from '../app/useTranscriptionRetry'
import { isLazyWorkspaceObjectMutationReady, useLazyWorkspaceObject, usePublishLoadedWorkspaceObject } from '../app/useLazyWorkspaceObject'
import { useObjectReferenceResolution } from '../app/useObjectReferenceResolution'
import type { TranscriptRecord } from '../domain/types'
import { useReadModelView } from '../app/readModel/hooks'
import { runPanelAction } from '../app/panelLifecycle'

/**
 * Read-only transcript text. `ghostText` is the live partial from the speech
 * engine (SpeechAnalyzer volatile result): shown after the committed text in
 * a muted style and hidden from screen readers (it changes every word).
 */
export function TranscriptTextDisplay({
  value,
  ghostText = '',
  expanded,
  onToggleExpanded,
}: {
  value: string
  ghostText?: string
  expanded: boolean
  onToggleExpanded: () => void
}): ReactNode {
  const committed = value.trim()
  const ghost = ghostText.trim()
  // Collapsed and longer than the preview: fade the cut-off last line (CSS [data-clipped])
  // so the preview reads as truncated rather than as text cut mid-line.
  const textRef = useRef<HTMLDivElement>(null)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const element = textRef.current
    if (!element) return
    const measure = () => setClipped(!expanded && element.scrollHeight > element.clientHeight + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [expanded, value, ghostText])
  return (
    <div className={`transcript-readable-shell${expanded ? ' is-expanded' : ''}`}>
      <div ref={textRef} className="transcript-readable-text" aria-label="Transcript" data-clipped={clipped || undefined}>
        {committed ? readableTranscriptText(value) : ghost ? null : <span className="transcript-readable-placeholder">Transcript</span>}
        {committed && ghost ? ' ' : null}
        {ghost ? <span className="transcript-ghost-text" aria-hidden="true">{ghost}</span> : null}
      </div>
      <ActionIconButton className="textarea-expand-button transcript-readable-expand-button" label={expanded ? 'Collapse transcript' : 'Expand transcript'} onClick={onToggleExpanded}>
        {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </ActionIconButton>
    </div>
  )
}

export function TranscriptObjectPanel({ panel }: { panel: Extract<WorkspacePanel, { type: 'transcript' }> }): ReactNode {
  const {
    transcription,
    renderRelatedNewButton,
    renderObjectHeaderMeta, renderPanelExpandAction,
    renderPanelFindBar, renderObjectHeaderActions,
  } = usePanelKit()
  const {
    objectRepository,
    relatedFilters,
    expandedTextareas, setExpandedTextareas,
  } = useWorkspace()
  const readModel = useReadModelView()
  const {
    openObjectKindPanel,
    openRawObjectText,
    setFocusedWorkspacePanelId, navActions,
  } = useNavigation()
  const transcriptTaskFilters = relatedFilters.get('transcript', 'task')
  const transcriptNoteFilters = relatedFilters.get('transcript', 'note')
  const {
    draftField, shouldShowObjectFieldError,
    markObjectFieldTouched, patchDraft,
    editorStates: { transcript: transcriptEditorState }, markObjectSaveAttempted,
  } = useVaultDrafts()
  const {
    recordForPanel,
    rawPathForObject,
    isWorkspaceObjectPersisted,
  } = useVaultRecords()
  const {
    updateTranscriptTaskSuggestion, createTaskAndRemoveSuggestion, removeTranscriptTaskSuggestion,
    crud,
    publishLoadedWorkspaceObject,
    invalidateWorkspaceObject,
    toggleObjectPinned,
    toggleObjectArchived,
  } = useRecordActions()
  const { personReferenceLabel } = useReferences()
  const { workspaceReady } = useVaultSettings()
      const definition = objectPanelDefinition('transcript')
      const persisted = isWorkspaceObjectPersisted(panel.transcriptId)
      const today = localDateKey()
      const indexedTranscript = objectRecordForIdFromReadModel(readModel, {
        kind: 'transcript',
        id: panel.transcriptId,
        today,
      })
      const draftTranscript = recordForPanel('transcript', panel.transcriptId)
      const fallbackRecord = persisted && indexedTranscript
        ? { ...draftTranscript, ...indexedTranscript, taskSuggestions: draftTranscript.taskSuggestions }
        : draftTranscript
      const lazyTranscript = useLazyWorkspaceObject<TranscriptRecord>(objectRepository, 'transcript', panel.transcriptId, { enabled: persisted })
      const mutationReady = isLazyWorkspaceObjectMutationReady(persisted, lazyTranscript)
      usePublishLoadedWorkspaceObject(lazyTranscript, 'transcript', publishLoadedWorkspaceObject)
      const record = lazyTranscript.status === 'loaded' ? lazyTranscript.object : fallbackRecord
      const title = transcriptDisplayName(record)
      const transcriptExpandedKey = `transcript:${record.id}:transcript`
      const objectKey = `transcript:${record.id}`
      const transcript = draftField(record.id, 'transcript', record.transcript)
      const suggestions = draftField(record.id, 'taskSuggestions', formatTaskSuggestions(record.taskSuggestions))
      const parsedSuggestions = parseTaskSuggestionDraft(suggestions, { allowEmptyTitle: true })
      const liveTranscriptState = transcriptLiveStatusFor(transcription.liveTranscriptStateByTranscriptId, record.id)
      const taskExtractionState = transcriptTaskExtractionStatusFor(transcription.liveTaskExtractionByTranscriptId, record.id)
      // E2: failed desktop chunks keep their audio (temp, ≤ 7 days) for a retry;
      // refresh the list whenever this transcript's recording state changes.
      const transcriptionRetry = useTranscriptionRetry(
        record.id,
        `${transcription.liveTranscriptId === record.id}|${liveTranscriptState.transcribing}|${liveTranscriptState.notice.kind}`,
        (retryId, text) => transcription.placeRecoveredTranscriptText(record.id, retryId, text),
        transcription.startTranscriptionJob,
      )
      // Project and task labels and ids come from the read model (whole vault), never from capped lists.
      const references = useObjectReferenceResolution(readModel)
      const selectedTranscriptPanelModel = selectTranscriptPanelModel(record, {
        references,
        draftField,
      })
      const transcriptFieldErrors = validateObjectFields(objectSchemas.transcript, {
        id: record.id,
        name: draftField(record.id, 'name', record.name),
        date: draftField(record.id, 'date', record.date),
        // Reference drafts hold ids (KIND-3); unpicked text shows the field's unresolved error.
        projectId: selectedTranscriptPanelModel.linkedProjectId,
        taskId: selectedTranscriptPanelModel.linkedTaskId,
        participants: referenceListDraftIds(draftField<unknown>(record.id, 'participants', record.participants), 'person'),
        transcript,
        taskSuggestions: parsedSuggestions,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      })
      const transcriptFieldError = (fieldKey: string, message = '') => shouldShowObjectFieldError(objectKey, fieldKey) ? message : ''
      const formDraft = kindFormDraft('transcript', record, draftField)
      const formErrors = {
        ...kindFormErrors('transcript', record, formDraft, transcriptFieldError),
        projectId: transcriptFieldError('projectId', transcriptFieldErrors.projectId || selectedTranscriptPanelModel.referenceError),
        taskId: transcriptFieldError('taskId', transcriptFieldErrors.taskId || selectedTranscriptPanelModel.referenceError),
      }
      const onFormChange = (key: string, next: unknown) => {
        markObjectFieldTouched(objectKey, key)
        patchDraft(record.id, key, next)
      }
      const linkedTaskFilter = relatedSearchValue(transcriptTaskFilters, record.id)
      const taskListFilters = relatedTaskListFilters(transcriptTaskFilters, record.id)
      const linkedTaskRows = queryTaskReadModelRows(readModel, {
        search: linkedTaskFilter,
        filters: taskListFilters,
        extraFilters: { transcriptId: record.id },
        today,
        limit: READ_MODEL_RELATED_LIST_LIMIT,
      })
      const allLinkedTaskRows = queryTaskReadModelRows(readModel, {
        search: '',
        filters: taskListFilters,
        extraFilters: { transcriptId: record.id },
        today,
        limit: READ_MODEL_RELATED_LIST_LIMIT,
      })
      const linkedTasks = objectRecordsFromConfiguredReadModelRows('task', linkedTaskRows?.rows ?? [])
      const linkedTaskRowsById = new Map((linkedTaskRows?.rows ?? []).map((row) => [row.id, row]))
      const linkedNoteFilter = relatedSearchValue(transcriptNoteFilters, record.id)
      const noteListFilters = relatedNoteListFilters(transcriptNoteFilters, record.id)
      const linkedNoteRows = queryNoteReadModelRows(readModel, {
        search: linkedNoteFilter,
        filters: noteListFilters,
        extraFilters: { transcriptId: record.id },
        limit: READ_MODEL_RELATED_LIST_LIMIT,
      })
      const allLinkedNoteRows = queryNoteReadModelRows(readModel, {
        search: '',
        filters: noteListFilters,
        extraFilters: { transcriptId: record.id },
        limit: READ_MODEL_RELATED_LIST_LIMIT,
      })
      const linkedNotes = objectRecordsFromConfiguredReadModelRows('note', linkedNoteRows?.rows ?? [])
      const transcriptLoadError = lazyTranscript.status === 'error' || lazyTranscript.status === 'missing'
        ? lazyTranscript.error
        : selectedTranscriptPanelModel.referenceError
      const invalidateTranscriptObject = () => invalidateWorkspaceObject('transcript', record.id)
      const relatedSectionModels = [
        relatedObjectSectionModel({
          config: relatedSectionConfigFor(objectKindRelatedSections('transcript'), 'task'),
          label: 'Tasks',
          heading: 'Tasks',
          records: linkedTasks,
          taskRows: linkedTasks.flatMap((task) => linkedTaskRowsById.get(task.id) ?? []),
          total: allLinkedTaskRows.totalCount,
          hiddenPreviewContext: { kind: 'transcript', id: record.id },
          showCount: false,
          compactHeader: true,
          action: renderRelatedNewButton('New task', !workspaceReady || !mutationReady, () => { patchDraft(record.id, draftChildrenField, true); void crud.create('task', { transcriptId: record.id }) }),
          filter: {
            value: linkedTaskFilter,
            onChange: (value) => relatedFilters.set('transcript', 'task', patchRelatedSearch(record.id, value)),
            placeholder: 'Search',
          },
        }),
        relatedObjectSectionModel({
          config: relatedSectionConfigFor(objectKindRelatedSections('transcript'), 'note'),
          label: 'Notes',
          heading: 'Notes',
          records: linkedNotes,
          rows: linkedNoteRows?.rows ?? [],
          total: allLinkedNoteRows.totalCount,
          hiddenPreviewContext: { kind: 'transcript', id: record.id },
          showCount: false,
          compactHeader: true,
          action: renderRelatedNewButton('New note', !workspaceReady || !mutationReady, () => { patchDraft(record.id, draftChildrenField, true); void crud.create('note', { transcriptId: record.id }) }),
          filter: {
            value: linkedNoteFilter,
            onChange: (value) => relatedFilters.set('transcript', 'note', patchRelatedSearch(record.id, value)),
            placeholder: 'Search',
          },
        }),
      ]
      return (
        <ObjectPanelRenderer
          key={panel.id}
          definition={definition}
          record={record}
          title={title}
          wrapFields={false}
          disabled={!workspaceReady || !mutationReady}
          fields={
            <div className="object-form">
              <FormFieldGrid>
                <ObjectFormFields
                  kind="transcript"
                  record={record}
                  draft={formDraft}
                  errors={formErrors}
                  disabled={!workspaceReady}
                  slots={['location', 'title', 'body']}
                  onChange={onFormChange}
                />
              </FormFieldGrid>
              <div>
                <ObjectFormFields
                  kind="transcript"
                  record={record}
                  draft={formDraft}
                  disabled={!workspaceReady}
                  slots={['after']}
                  onChange={onFormChange}
                />
              </div>
              <PanelSection
                className="transcript-body-section"
                title="Transcript"
                status={(
                  <TranscriptRecorderStatus
                    // Recording saves the transcript: never before its file has loaded (STORE-4).
                    workspaceReady={workspaceReady && mutationReady}
                    record={record}
                    liveTranscriptId={transcription.liveTranscriptId}
                    liveTranscribing={liveTranscriptState.transcribing}
                    liveSuggestionPending={taskExtractionState.pending}
                    liveTranscriptNotice={liveTranscriptState.notice}
                    liveTaskExtractionNotice={taskExtractionState.notice}
                    startLiveTranscript={(transcriptRecord) => {
                      setExpandedTextareas((current) => ({ ...current, [transcriptExpandedKey]: true }))
                      return transcription.startLiveTranscript(transcriptRecord)
                    }}
                    stopLiveTranscript={transcription.stopLiveTranscript}
                    failedTranscriptionCount={transcriptionRetry.count}
                    retryingTranscription={transcriptionRetry.retrying}
                    retryTranscriptionError={transcriptionRetry.error}
                    onRetryTranscription={() => void transcriptionRetry.retry()}
                  />
                )}
              >
                  <div>
                    <span className="sr-only">Transcript</span>
                    <TranscriptTextDisplay
                      value={transcript}
                      ghostText={liveTranscriptState.ghostText}
                      expanded={Boolean(expandedTextareas[transcriptExpandedKey])}
                      onToggleExpanded={() => setExpandedTextareas((current) => ({ ...current, [transcriptExpandedKey]: !current[transcriptExpandedKey] }))}
                    />
                  </div>
              </PanelSection>
              <PanelSection className="object-suggestion-section" title="Task Suggestions">
                <ObjectSuggestionList
                  disabled={!workspaceReady || !mutationReady}
                  suggestions={activeTaskSuggestions(parsedSuggestions)}
                  assigneeSearch={referenceSearchesFor(readModel).forKind('person')}
                  assigneeLabel={personReferenceLabel}
                  onOpenAssignee={(personId) => openObjectKindPanel('person', personId)}
                  onChange={(index, suggestion) => updateTranscriptTaskSuggestion(record, index, suggestion)}
                  onCreate={(index, suggestion) => void createTaskAndRemoveSuggestion(record, index, suggestion)}
                  onRemove={(index) => removeTranscriptTaskSuggestion(record, index)}
                />
              </PanelSection>
              <FlashcardExtractionSection
                sourceId={record.id}
                sourceText={() => transcript}
                disabled={!workspaceReady || !mutationReady}
              />
            </div>
          }
          relatedSections={<RelatedObjectSections parentKind="transcript" parentId={record.id} sections={relatedSectionModels} />}
          metadata={renderObjectHeaderMeta(record)}
          expandAction={renderPanelExpandAction(panel)}
          findBar={renderPanelFindBar(panel.id)}
          saveError={transcriptLoadError}
          actions={renderObjectHeaderActions({
            ...fileBackedObjectHeaderActions(
              'transcript',
              record,
              title,
              transcriptEditorState(record),
              isWorkspaceObjectPersisted(record.id) && mutationReady,
              mutationReady,
              rawPathForObject,
              openRawObjectText,
              () => crud.save('transcript', record),
              invalidateTranscriptObject,
              toggleObjectPinned,
              toggleObjectArchived,
            ),
            onDelete: () => {
              if (!mutationReady) return
              invalidateTranscriptObject()
              return crud.delete('transcript', record)
            },
            onClose: () => runPanelAction(navActions, 'panel.close', panel.id),
            onSaveAttempt: () => markObjectSaveAttempted(`transcript:${record.id}`),
          })}
          onFocusCapture={() => setFocusedWorkspacePanelId(panel.id)}
          onPointerDown={(event) => focusPanelOnPointerDown(event, () => setFocusedWorkspacePanelId(panel.id))}
        />
      )
}
