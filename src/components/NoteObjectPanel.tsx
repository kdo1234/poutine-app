import { useEffect, useRef, useState, type ReactNode } from 'react'
import { openNoteSelectionChatMenuAction } from '../app/actions/chatActions'
import { rawObjectSourceId } from '../app/rawPanelSource'
import { referenceDraftDisplay } from '../domain/referenceDraft'
import { noteDraftReferences } from '../domain/objectEditorState'
import { useReferences } from '../app/contexts/ReferencesContextHooks'
import { ObjectPanelRenderer } from './ObjectPanelRenderer'
import { FormFieldGrid } from './FormFieldGrid'
import { ObjectFormFields } from './ObjectFormFields'
import { MarkdownBodyField } from './widgets/MarkdownBodyField'
import { kindFormDraft } from '../app/objectFormModel'
import { preloadMarkdownBodyEditor } from './markdownBodyEditorLoader'
import { NoteEmbeddedObjectsRail, NoteEmbeddedObjectsToggle } from './NoteEmbeddedObjects'
import { FlashcardExtractionSection } from './FlashcardExtractionSection'
import { objectPanelDefinition } from '../domain/objectPanelDefinitions'
import { editableFields, objectSchemas } from '../domain/objectSchemas'
import { noteDisplayTitle } from '../domain/references'
import { buildNoteEmbeddedObjectsModel } from '../app/noteEmbeddedObjects'
import type { WorkspacePanel } from '../app/types'
import { useObjectReferenceResolution } from '../app/useObjectReferenceResolution'
import { useVaultSettings } from '../app/contexts/VaultSettingsContextHooks'
import { useVaultRecords } from '../app/contexts/VaultRecordsHooks'
import { useRecordActions } from '../app/contexts/RecordActionsContextHooks'
import { draftChildrenField, mechanicalWriteDraftField } from '../domain/draftFirst'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import { usePanelKit } from '../app/contexts/PanelHelpersContextHooks'
import { focusPanelOnPointerDown } from '../app/panelFocusEvents'
import { useWorkspace } from '../app/contexts/WorkspaceContextHooks'
import { useLastLoadedWorkspaceObject, useLazyWorkspaceObject, usePublishLoadedWorkspaceObject } from '../app/useLazyWorkspaceObject'
import { forgetObjectRemovedElsewhereInBoundVault } from '../services/localObjectMergeHints'
import { NoticeCard } from './NoticeCard'
import { appErrorDetailEntry } from '../services/vaultFileErrorMessage'
import { noteEditorError, notePanelEditable, notePanelLoadsFile, notePanelSource, noteRemovedNotice } from '../app/notePanelSource'
import { portableSharedNote, shareNoteText } from '../app/noteShare'
import { macNoteExportActions, macNoteExportApi, macNoteExportKind, notePrintElement, runMacNoteExport, type MacNoteExportActionId } from '../app/noteExport'
import { publishAppNotice } from '../app/appNoticeStore'
import { noteExportFailedNotice, noteShareCopiedNotice, noteShareFailedNotice } from '../domain/appNotices'
import { noteAttachmentLinks, noteEmbeddedObjectReferences } from '../app/notePanelModel'
import { objectRecordForIdFromReadModel } from '../app/readModelListRows'
import { useNoteCheckboxTaskMirror } from '../app/useNoteCheckboxTaskMirror'
import { projectBreadcrumbReference } from '../app/projectBreadcrumbRecords'
import { localDateKey } from '../app/uiText'
import type { NoteRecord } from '../domain/types'
import { useNoteBodyEditorBinding } from '../app/useNoteBodyEditorBinding'
import { clearPendingLocalEdit, hasPendingLocalEdit, usePendingLocalEditTracking } from '../app/pendingLocalEdits'
import type { MarkdownBodyEditorCommands } from './MarkdownBodyEditor'
import { usePlatformUiPolicy } from '../app/platformPolicy'
import { BottomSheet } from './BottomSheet'
import { NoteDetailsLine, NoteDetailsSheet } from './NoteDetailsSheet'
import type { ObjectHeaderExtraAction } from './phoneActionBarModel'
import { objectOverflowMenuActions } from '../menu/objectOverflow.gen'
import { menuActionLabel } from '../menu/menuActionRegistryModel'
import { FileDown, FileText, Info, Link2, Printer, Sparkles } from 'lucide-react'
import { ShareActionIcon } from './ActionIcons'
import { useReadModelView } from '../app/readModel/hooks'
import { useReadModel } from '../app/readModel/useReadModel'
import { adoptNoteImageFromOtherNote } from '../app/noteAssetCopy'
import { opensAsPlainText } from '../domain/largeNoteBudget'
import { noteBodyLineHighlight, notePanelHighlightLine } from '../app/noteLineHighlight'
import { runPanelAction } from '../app/panelLifecycle'
import { openObjectAction } from '../app/actions/objectActions'

const noteUnavailableMessage = 'This note could not be read from its file, so it can\'t be shown or edited right now.'

function macNoteExportIcon(id: MacNoteExportActionId): ReactNode {
  if (id === 'note-print') return <Printer size={16} />
  if (id === 'note-save-pdf') return <FileDown size={16} />
  if (id === 'note-export-markdown') return <FileText size={16} />
  return <ShareActionIcon size={16} />
}

export function NoteObjectPanel({ panel }: { panel: Extract<WorkspacePanel, { type: 'note' }> }): ReactNode {
  const [bodyEditorContainer, setBodyEditorContainer] = useState<HTMLDivElement | null>(null)
  const {
    objectReferenceLabel,
    renderObjectHeaderMeta, renderPanelExpandAction,
    renderPanelFindBar, renderObjectHeaderActions,
  } = usePanelKit()
  // N1: iPhone/iPad get the Notes-style chrome (content first, details in a sheet, modes in •••).
  const notesChrome = usePlatformUiPolicy().noteEditorChrome === 'notes'
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [flashcardsOpen, setFlashcardsOpen] = useState(false)
  const [editorViewMode, setEditorViewMode] = useState<'rich-text' | 'source'>('rich-text')
  const editorCommandsRef = useRef<MarkdownBodyEditorCommands | null>(null)
  const {
    openRawObjectText,
    setFocusedWorkspacePanelId, navActions,
  } = useNavigation()
  const {
    draftField, draftFieldRef,
    markObjectFieldTouched, patchDraft, patchDrafts,
    editorStates: { note: noteEditorState }, markObjectSaveAttempted, objectSaveErrors,
  } = useVaultDrafts()
  const { objectRepository } = useWorkspace()
  const readModel = useReadModelView()
  const { primary: readModelReader } = useReadModel()
  const {
    recordForPanel,
    rawPathForObject,
    isWorkspaceObjectPersisted,
  } = useVaultRecords()
  const { personNamesForIds } = useReferences()
  const {
    crud,
    sourceCreateFromFile,
    publishLoadedWorkspaceObject,
    invalidateWorkspaceObject,
    toggleObjectPinned,
    toggleObjectArchived,
  } = useRecordActions()
  // Reference labels and ids come from the read model (whole vault), never from capped lists.
  const references = useObjectReferenceResolution(readModel)
  const { workspaceReady, vaultPath, showAppError, vaultSettings } = useVaultSettings()
  const [embeddedObjectsVisible, setEmbeddedObjectsVisible] = useState(false)

  useEffect(() => {
    preloadMarkdownBodyEditor()
  }, [])
      const definition = objectPanelDefinition('note')
      const persisted = isWorkspaceObjectPersisted(panel.noteId)
      const indexedNote = objectRecordForIdFromReadModel(readModel, {
        kind: 'note',
        id: panel.noteId,
      })
      const fallbackNote = indexedNote ?? recordForPanel('note', panel.noteId)
      // Unknown is not absent (READ-2): a note this window did not create is read from its file
      // even when the persisted-id set does not list it (that set fails empty, and lags a note
      // another window or a sync just wrote); it is a blank new note only when the file says so.
      const createdHere = draftField<string | undefined>(panel.noteId, 'body', undefined) !== undefined
      const lastLoadedNote = useLastLoadedWorkspaceObject<NoteRecord>(panel.noteId)
      const shownFromFile = lastLoadedNote.object !== null
      const lazyNote = useLazyWorkspaceObject<NoteRecord>(objectRepository, 'note', panel.noteId, { enabled: notePanelLoadsFile({ persisted, createdHere, shownFromFile }) })
      lastLoadedNote.observe(lazyNote)
      const source = notePanelSource({ persisted, createdHere, shownFromFile, lazy: lazyNote })
      const mutationReady = notePanelEditable(source)
      usePublishLoadedWorkspaceObject(lazyNote, 'note', publishLoadedWorkspaceObject)
      // Removed elsewhere: the note as the panel last showed it, so Restore writes it back.
      const note = lazyNote.status === 'loaded' ? lazyNote.object : source.status === 'removed' && lastLoadedNote.object ? lastLoadedNote.object : fallbackNote
      const noteLoadError = source.status === 'unavailable' ? source.error || noteUnavailableMessage : ''
      // FR6/FR7: Restore writes the note as last shown (with its draft) back; Close leaves it removed.
      const restoreRemovedNote = () => {
        forgetObjectRemovedElsewhereInBoundVault(note.id, panel.vaultId)
        void crud.save('note', note)
      }
      const closeRemovedNote = () => runPanelAction(navActions, 'panel.close', panel.id)
      const taskReferences = references.forKind('task')
      const transcriptReferences = references.forKind('transcript')
      const title = noteDisplayTitle(draftField(panel.noteId, 'body', note?.body), mutationReady ? undefined : 'Note')
      const bodyField = editableFields(objectSchemas.note).find((field) => field.key === 'body')
      const objectKey = `note:${note.id}`
      // Dirty from the first keystroke, before the editor's commit debounce.
      usePendingLocalEditTracking(bodyEditorContainer, vaultPath, note.id)
      const bodyBinding = useNoteBodyEditorBinding({
        noteId: note.id,
        baseBody: note.body ?? '',
        draftBody: draftField<string | undefined>(note.id, 'body', undefined),
        pendingLocalEdit: hasPendingLocalEdit(vaultPath, note.id),
      })
      const bodyDraft = bodyBinding.value
      // Reference drafts hold ids (KIND-3); what the fields show is each id's current label.
      const taskDraft = draftField(note.id, 'taskId', note.taskId ?? '')
      const projectDraft = draftField(note.id, 'projectId', note.projectId ?? '')
      const { linkedProjectId, resolver: projectReferences } = projectBreadcrumbReference(projectDraft, {
        references,
        readModel,
        today: localDateKey(),
      })
      const checkboxTaskMirror = useNoteCheckboxTaskMirror({
        noteId: note.id,
        body: bodyDraft,
        projectId: linkedProjectId || undefined,
        enabled: mutationReady,
        onBodyChange: (nextBody, intent) => {
          bodyBinding.bodyChanged(nextBody)
          markObjectFieldTouched(objectKey, 'body')
          if (intent === 'mechanical') patchDrafts(note.id, { body: nextBody, [mechanicalWriteDraftField]: true })
          else patchDraft(note.id, 'body', nextBody)
          clearPendingLocalEdit(vaultPath, note.id)
        },
        onError: (message) => showAppError(appErrorDetailEntry(`note/${note.id}`, message), { supersedes: 'editor' }),
      })
      const transcriptDraft = draftField(note.id, 'transcriptId', note.transcriptId ?? '')
      const sourceChatLabel = note.sourceChatId ? objectReferenceLabel(note.sourceChatId) : ''
      const embeddedObjectReferences = noteEmbeddedObjectReferences({ ...note, body: bodyDraft }, {
        readModel,
        today: localDateKey(),
      })
      const embeddedObjectsModel = buildNoteEmbeddedObjectsModel({
        note: { ...note, body: bodyDraft },
        references: embeddedObjectReferences,
      })
      const noteDetailParts = [
        referenceDraftDisplay(projectDraft, 'project', projectReferences.labelFor),
        referenceDraftDisplay(taskDraft, 'task', taskReferences.labelFor),
        referenceDraftDisplay(transcriptDraft, 'transcript', transcriptReferences.labelFor),
        // The people the Details sheet's field shows: the draft's person ids, by their current names.
        personNamesForIds(noteDraftReferences(note, draftField).people).join(', '),
        sourceChatLabel,
      ]
      const macExport = macNoteExportApi()
      const portableNote = () => portableSharedNote({
        body: bodyDraft,
        titleForId: (id) => {
          const live = objectReferenceLabel(id)
          return live && live !== id ? live : undefined
        },
        readModel,
        today: localDateKey(),
        ...(vaultSettings.currentUserId ? { currentUserId: vaultSettings.currentUserId } : {}),
      })
      const macExportActions: ObjectHeaderExtraAction[] = macExport ? macNoteExportActions.map((action) => ({
        id: action.id,
        label: action.label,
        icon: macNoteExportIcon(action.id),
        systemImage: action.systemImage,
        onClick: () => {
          const kind = macNoteExportKind(action.id)
          void runMacNoteExport({
            action: kind,
            text: portableNote(),
            fileName: title,
            exportNote: macExport.exportNote,
            renderedNote: kind === 'print' || kind === 'pdf' ? notePrintElement(bodyEditorContainer) : null,
            onFailed: () => publishAppNotice(kind === 'share' ? noteShareFailedNotice() : noteExportFailedNotice(kind)),
          })
        },
      })) : []
      const notesChromeActions: ObjectHeaderExtraAction[] = notesChrome ? [
        ...(macExport ? [] : [{
          id: 'note-share',
          label: 'Share',
          icon: <ShareActionIcon size={16} />,
          systemImage: 'square.and.arrow.up',
          placement: 'bar' as const,
          onClick: () => {
            const share = typeof navigator.share === 'function' ? (data: { title?: string; text?: string }) => navigator.share(data) : undefined
            const writeText = navigator.clipboard?.writeText?.bind(navigator.clipboard)
            void shareNoteText({
              title,
              text: portableNote(),
              share,
              writeText,
              onCopied: () => publishAppNotice(noteShareCopiedNotice()),
              onFailed: () => publishAppNotice(noteShareFailedNotice()),
            })
          },
        }]),
        { id: 'note-details', label: 'Details…', icon: <Info size={16} />, systemImage: 'info.circle', onClick: () => setDetailsOpen(true) },
        ...(embeddedObjectsModel.totalCount > 0 ? [{
          id: 'note-linked-objects',
          label: embeddedObjectsVisible ? 'Hide linked objects' : `Linked objects (${embeddedObjectsModel.totalCount})`,
          icon: <Link2 size={16} />,
          systemImage: 'link',
          onClick: () => setEmbeddedObjectsVisible((current) => !current),
        }] : []),
      ] : []
      const noteExtraActions: ObjectHeaderExtraAction[] = [
        ...macExportActions,
        ...notesChromeActions,
        {
          id: 'note-extract-flashcards',
          label: menuActionLabel(objectOverflowMenuActions, 'note-extract-flashcards'),
          icon: <Sparkles size={16} />,
          systemImage: 'rectangle.stack',
          onClick: () => setFlashcardsOpen(true),
        },
      ]
      const noteActions = (
        <>
          {notesChrome ? null : (
            <NoteEmbeddedObjectsToggle
              count={embeddedObjectsModel.totalCount}
              pressed={embeddedObjectsVisible}
              disabled={embeddedObjectsModel.totalCount === 0}
              onToggle={() => setEmbeddedObjectsVisible((current) => !current)}
            />
          )}
          {renderObjectHeaderActions({
            extraActions: noteExtraActions,
            kind: 'note',
            objectKey: note.id,
            record: note,
            save: () => {
              if (!mutationReady) return
              invalidateWorkspaceObject('note', note.id)
              return crud.save('note', note)
            },
            state: noteEditorState(note),
            saved: (persisted || source.status === 'file') && mutationReady,
            history: { id: note.id, title, filePath: rawPathForObject('note', note.id) },
            raw: { onClick: () => openRawObjectText(`Raw ${title}`, rawObjectSourceId('note', panel.noteId), rawPathForObject('note', panel.noteId)) },
            objectId: { label: 'Note', value: note.id, title },
            pinned: note.pinned,
            onTogglePinned: () => { if (mutationReady) toggleObjectPinned('note', note.id) },
            archived: note.archived,
            onToggleArchived: () => { if (mutationReady) toggleObjectArchived('note', note.id) },
            onDelete: () => mutationReady ? crud.delete('note', note) : undefined,
            onClone: () => mutationReady ? crud.clone('note', note) : undefined,
            onClose: () => runPanelAction(navActions, 'panel.close', panel.id),
            onSaveAttempt: () => markObjectSaveAttempted(`note:${note.id}`),
            // Discard Changes / field undo replace the body under the editor (it holds
            // its own text): the editor shows the file or the restored draft, never re-emits.
            draftReload: {
              beforeDiscard: () => {
                editorCommandsRef.current?.discardPendingChange()
                clearPendingLocalEdit(vaultPath, note.id)
              },
              reloaded: (object) => {
                const reloadedBody = object && typeof (object as NoteRecord).body === 'string' ? (object as NoteRecord).body : note.body ?? ''
                bodyBinding.replaceEditorBody(reloadedBody, { whileBaseIs: note.body ?? '' })
              },
            },
            onFieldUndone: () => {
              const restoredBody = draftFieldRef(note.id, 'body', note.body ?? '')
              if (restoredBody !== bodyDraft) bodyBinding.replaceEditorBody(restoredBody)
            },
          })}
        </>
      )
      // FR12: a huge note opens as plain Markdown text; the highlight below follows it.
      const plainText = opensAsPlainText(bodyDraft)
      const noteDetailFields = (
        <ObjectFormFields
          kind="note"
          record={note}
          draft={kindFormDraft('note', note, draftField)}
          errors={{ projectId: references.error, taskId: references.error, transcriptId: references.error }}
          disabled={!workspaceReady}
          slots={['location', 'after']}
          onChange={(key, next) => {
            markObjectFieldTouched(objectKey, key)
            patchDraft(note.id, key, next)
          }}
        />
      )
      return (
        <ObjectPanelRenderer
          key={panel.id}
          definition={definition}
          record={note}
          title={title}
          wrapFields={false}
          bodyClassName="panel-body-full-height-editor"
          disabled={!workspaceReady || !mutationReady}
          saveError={objectSaveErrors[objectKey] || noteLoadError}
          fields={
            <div className="object-form object-full-height-editor">
              {source.status === 'removed' ? (
                <NoticeCard
                  title={noteRemovedNotice.heading}
                  heading={noteRemovedNotice.heading}
                  message={source.error}
                  action={{ label: noteRemovedNotice.restore, onClick: restoreRemovedNote }}
                  dismissLabel={noteRemovedNotice.close}
                  onDismiss={closeRemovedNote}
                />
              ) : null}
              {notesChrome ? null : <FormFieldGrid>{noteDetailFields}</FormFieldGrid>}
              {notesChrome ? (
                <NoteDetailsSheet open={detailsOpen} onClose={() => setDetailsOpen(false)}>
                  <FormFieldGrid>{noteDetailFields}</FormFieldGrid>
                </NoteDetailsSheet>
              ) : null}
              {bodyField ? (
                <div className="markdown-linked-layout" data-linked-visible={embeddedObjectsVisible ? 'true' : undefined}>
                  <MarkdownBodyField
                    panelId={panel.id}
                    recordId={note.id}
                    errorKey={objectKey}
                    kindLabel="note"
                    label={bodyField.label}
                    disabled={!workspaceReady || !mutationReady}
                    value={bodyDraft}
                    binding={bodyBinding}
                    chrome={notesChrome ? 'notes' : 'toolbar'}
                    containerRef={setBodyEditorContainer}
                    onChange={(next) => {
                      markObjectFieldTouched(objectKey, 'body')
                      patchDraft(note.id, 'body', next)
                    }}
                    onEditorError={(message) => showAppError(noteEditorError(note.id, message), { supersedes: 'editor' })}
                    host={{
                      onAttachFile: async (file) => {
                        patchDraft(note.id, draftChildrenField, true)
                        // The draft's task and project, as they are when the file is attached.
                        return sourceCreateFromFile(file, noteAttachmentLinks(note, draftFieldRef))
                      },
                      onChatSelection: (text, rect) => openNoteSelectionChatMenuAction(navActions, note, text, rect),
                      adoptMissingImage: (source) => adoptNoteImageFromOtherNote({ vaultPath, noteId: note.id, source, readModel: readModelReader }),
                      onPromoteCheckbox: checkboxTaskMirror.promoteCheckboxToTask,
                      onUndoPromotedTask: checkboxTaskMirror.undoPromotedTask,
                      missingTaskIds: checkboxTaskMirror.missingTaskIds,
                      linkedTaskLines: checkboxTaskMirror.linkedTaskLines,
                      onRenameLinkedTask: checkboxTaskMirror.renameLinkedTask,
                      onToggleLinkedTask: checkboxTaskMirror.toggleLinkedTask,
                      commandsRef: editorCommandsRef,
                      onViewModeChange: (mode) => setEditorViewMode(mode === 'source' ? 'source' : 'rich-text'),
                      highlightLine: noteBodyLineHighlight({ lineIndex: notePanelHighlightLine(panel), plainText, source: editorViewMode === 'source' }),
                      titleAccessory: notesChrome ? <NoteDetailsLine parts={noteDetailParts} onOpen={() => setDetailsOpen(true)} /> : undefined,
                    }}
                  />
                  {embeddedObjectsVisible ? <NoteEmbeddedObjectsRail model={embeddedObjectsModel} onOpenObject={(reference) => openObjectAction(navActions, reference)} /> : null}
                </div>
              ) : null}
              <BottomSheet open={flashcardsOpen} title="Extract flashcards" size="lg" dismissGesture onClose={() => setFlashcardsOpen(false)}>
                <FlashcardExtractionSection
                  sourceId={note.id}
                  sourceText={() => bodyDraft}
                  disabled={!workspaceReady || !mutationReady}
                />
              </BottomSheet>
            </div>
          }
          metadata={renderObjectHeaderMeta(note)}
          expandAction={renderPanelExpandAction(panel)}
          findBar={renderPanelFindBar(panel.id)}
          actions={noteActions}
          onFocusCapture={() => setFocusedWorkspacePanelId(panel.id)}
          onPointerDown={(event) => focusPanelOnPointerDown(event, () => setFocusedWorkspacePanelId(panel.id))}
        />
      )
}
