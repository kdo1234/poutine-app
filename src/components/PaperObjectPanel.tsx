import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Eye, Table2, X } from 'lucide-react'
import { EditActionIcon } from './ActionIcons'
import { ObjectPanelRenderer } from './ObjectPanelRenderer'
import { useSchemaObjectPanel } from './useSchemaObjectPanel'
import { FormFieldGrid } from './FormFieldGrid'
import { ObjectFormFields } from './ObjectFormFields'
import { kindFormDraft, kindFormErrors } from '../app/objectFormModel'
import { PaperRowsPreview, RelatedObjectSections } from './ObjectPanelShared'
import { PaperInkViewer } from './PaperInkViewer'
import { TextButton } from './TextButton'
import { objectPanelDefinition } from '../domain/objectPanelDefinitions'
import { objectSchemas, validateObjectFields } from '../domain/objectSchemas'
import { normalizePaperInkDocument, paperInkVaultPath, paperRecordToInkDocument } from '../domain/paperInk'
import { paperListTitle } from '../domain/references'
import { formatLocalDate } from '../domain/dateDisplay'
import { objectKindRelatedSections } from '../domain/objectKindRelatedSections'
import { paperPanelReferenceModel, paperRelatedSectionModels } from '../app/paperPanelModel'
import type { PaperInkDocument } from '../domain/types'
import type { WorkspacePanel } from '../app/types'
import { useReferences } from '../app/contexts/ReferencesContextHooks'
import { useMountedVaultRuntimes } from '../app/contexts/MountedVaultRuntimesHooks'
import { useVaultSettings } from '../app/contexts/VaultSettingsContextHooks'
import { useVaultRecords } from '../app/contexts/VaultRecordsHooks'
import { useRecordActions } from '../app/contexts/RecordActionsContextHooks'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { useWorkspace } from '../app/contexts/WorkspaceContextHooks'
import { usePanelKit } from '../app/contexts/PanelHelpersContextHooks'
import { isIPadDeviceClass } from '../app/deviceClass'
import { useDeviceClass } from '../app/deviceClassContext'
import { platformApi, corePlatformApi } from '../platform/platformApi'
import { vaultFormatMarkerPath, vaultFormatRefusal } from '../domain/vaultFormat'
import { buildInfo } from '../app/buildInfo'
import { useOptionalModelConfig } from '../app/contexts/ModelConfigContextHooks'
import { openNativePaperEditor } from '../platform/poutinePaperEditor'
import { patchRelatedSearch } from '../app/relatedListFilters'
import { localDateKey } from '../app/uiText'
import { projectBreadcrumbReference } from '../app/projectBreadcrumbRecords'
import { useObjectReferenceResolution } from '../app/useObjectReferenceResolution'
import { openNativePaperEditorAfterLayoutSave, paperInkViewOnlyText, paperRowObjectViewSummary, paperSidecarPresence, type PaperSidecarPresence } from './PaperObjectPanelModel'
import { isMissingFileError, userFacingError } from '../domain/errorText/errorCore.ts'
import { logRuntimeError } from '../services/logger'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { trimTrailingSlashes } from '../domain/trailingTrim'

export function PaperObjectPanel({ panel }: { panel: Extract<WorkspacePanel, { type: 'paper' }> }): ReactNode {
  const { renderRelatedNewButton } = usePanelKit()
  const { relatedFilters } = useWorkspace()
  const paperTaskFilters = relatedFilters.get('paper', 'task')
  const paperNoteFilters = relatedFilters.get('paper', 'note')
  const { draftField, editorStates: { paper: paperEditorState } } = useVaultDrafts()
  const { recordForPanel } = useVaultRecords()
  const { crud } = useRecordActions()
  const { personNamesForIds } = useReferences()
  const { workspaceReady, vaultSettings } = useVaultSettings()
  const modelConfig = useOptionalModelConfig()
  const runtimes = useMountedVaultRuntimes()
  // The paper's own vault, never the window's primary path. A named vault that is not
  // mounted is refused: reading or opening against the primary would write the wrong folder.
  const panelVaultPath = trimTrailingSlashes(runtimes.runtimes.get(panel.vaultId)?.path ?? '')
  const deviceClass = useDeviceClass()
  const [nativePaperEditorErrorState, setNativePaperEditorErrorState] = useState({ paperId: '', message: '' })
  const [sidecarInkDocument, setSidecarInkDocument] = useState<{ paperId: string; document: PaperInkDocument } | null>(null)
  const [sidecarInkStatusState, setSidecarInkStatusState] = useState({ paperId: '', message: '' })
  const [sidecarPresenceState, setSidecarPresenceState] = useState<{ paperId: string; presence: PaperSidecarPresence }>({ paperId: '', presence: 'unknown' })
  const [readOnlyDrawingOpenState, setReadOnlyDrawingOpenState] = useState({ paperId: '', open: false })
  const [rowsPreviewOpenState, setRowsPreviewOpenState] = useState({ paperId: '', open: false })
  const nativePaperEditorOpenBlockedRef = useRef(false)
  const nativePaperEditorTickRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const nativePaperEditorDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (nativePaperEditorTickRef.current) {
      clearTimeout(nativePaperEditorTickRef.current)
      nativePaperEditorTickRef.current = null
    }
    if (nativePaperEditorDebounceRef.current) {
      clearTimeout(nativePaperEditorDebounceRef.current)
      nativePaperEditorDebounceRef.current = null
    }
    nativePaperEditorOpenBlockedRef.current = false
  }, [panel.paperId])
      const definition = objectPanelDefinition('paper')
      const today = localDateKey()
      const scaffold = useSchemaObjectPanel({
        kind: 'paper',
        panel,
        objectId: panel.paperId,
        blankRecord: () => recordForPanel('paper', panel.paperId),
        readModelToday: today,
      })
      const { record, mutationReady, fieldError, readModel } = scaffold
      const page = record
      const paperReferences = paperPanelReferenceModel(page, { readModel })
      // Project labels and ids come from the read model (whole vault), never from capped lists.
      const references = useObjectReferenceResolution(readModel)
      const inkDocument = paperRecordToInkDocument(page)
      const visibleInkDocument = sidecarInkDocument?.paperId === page.id ? sidecarInkDocument.document : inkDocument
      const nativePaperEditorError = nativePaperEditorErrorState.paperId === page.id ? nativePaperEditorErrorState.message : ''
      const sidecarInkStatus = sidecarInkStatusState.paperId === page.id ? sidecarInkStatusState.message : ''
      // Hosts without a file reader cannot see native ink; keep Layout editable there.
      const sidecarPresence: PaperSidecarPresence = !corePlatformApi()?.readFile
        ? 'absent'
        : sidecarPresenceState.paperId === page.id ? sidecarPresenceState.presence : 'unknown'
      const readOnlyDrawingOpen = readOnlyDrawingOpenState.paperId === page.id && readOnlyDrawingOpenState.open
      const rowsPreviewOpen = rowsPreviewOpenState.paperId === page.id && rowsPreviewOpenState.open
      const setNativePaperEditorError = (message: string) => setNativePaperEditorErrorState({ paperId: page.id, message })
      const setReadOnlyDrawingOpen = (open: boolean) => setReadOnlyDrawingOpenState({ paperId: page.id, open })
      const setRowsPreviewOpen = (open: boolean) => setRowsPreviewOpenState({ paperId: page.id, open })
      const paperDate = draftField(page.id, 'date', page.date)
      const paperName = draftField(page.id, 'name', page.name)
      const formDraft = kindFormDraft('paper', page, draftField)
      // The project draft holds the picked id (KIND-3); the field shows its current label.
      const paperProjectValue = draftField(page.id, 'projectId', page.projectId ?? '')
      const { linkedProjectId } = projectBreadcrumbReference(paperProjectValue, { references, readModel, today })
      const title = paperListTitle({ ...record, name: paperName, date: paperDate })
      const paperFieldErrors = validateObjectFields(objectSchemas.paper, {
        id: page.id,
        date: paperDate,
        name: paperName,
        projectId: linkedProjectId,
        participants: page.participants,
        rows: page.rows,
        createdAt: page.createdAt,
        updatedAt: page.updatedAt,
      })
      const projectError = fieldError('projectId', paperFieldErrors.projectId)
      const paperLoadError = scaffold.lazyLoadError ?? (references.error || paperReferences.linkedTaskError)
      const relatedSectionModels = paperRelatedSectionModels(page, {
        readModel,
        taskFilters: paperTaskFilters,
        noteFilters: paperNoteFilters,
        configs: objectKindRelatedSections('paper'),
        taskAction: renderRelatedNewButton('New task', !workspaceReady || !mutationReady, () => void crud.create('task', { projectId: page.projectId, assignees: page.participants })),
        noteAction: renderRelatedNewButton('New note', !workspaceReady || !mutationReady, () => void crud.create('note', { projectId: page.projectId, taskId: page.taskId, people: page.participants })),
        onTaskFilterChange: (value: string) => relatedFilters.set('paper', 'task', patchRelatedSearch(page.id, value)),
        onNoteFilterChange: (value: string) => relatedFilters.set('paper', 'note', patchRelatedSearch(page.id, value)),
      })
      useEffect(() => {
        let cancelled = false
        const api = platformApi()
        if (!workspaceReady || !panelVaultPath || !api?.readFile) {
          if (workspaceReady && !panelVaultPath) setNativePaperEditorErrorState({ paperId: page.id, message: 'This vault is not open on this device.' })
          return () => {
            cancelled = true
          }
        }
        const root = panelVaultPath
        const inkPath = joinVaultPath(root, paperInkVaultPath(page.id))
        const pendingInk = api.readFile(inkPath)
        void (async () => {
          try {
            const raw = await pendingInk
            if (cancelled) return
            setSidecarPresenceState({ paperId: page.id, presence: 'present' })
            const document = normalizePaperInkDocument(JSON.parse(raw), page)
            setSidecarPresenceState({ paperId: page.id, presence: paperSidecarPresence(document, page.layout) })
            setSidecarInkDocument({ paperId: page.id, document })
            setSidecarInkStatusState({ paperId: page.id, message: document.updatedAt ? `Saved ${formatLocalDate(document.updatedAt, 'dateTime')}` : '' })
          } catch (error) {
            if (cancelled) return
            if (isMissingFileError(error)) {
              setSidecarPresenceState({ paperId: page.id, presence: 'absent' })
              return
            }
            setSidecarPresenceState({ paperId: page.id, presence: 'present' })
            setSidecarInkStatusState({ paperId: page.id, message: userFacingError(error, { action: 'load the drawing' }) })
          }
        })()
        // Vault stamped by a newer build: warn next to "Edit with Apple Pencil" (native refuses to edit too).
        const pending = api.readFile(joinVaultPath(root, vaultFormatMarkerPath))
        void (async () => {
          try {
            const raw = await pending
            const warning = vaultFormatRefusal(raw, buildInfo.appVersion)
            if (!cancelled && warning) setNativePaperEditorErrorState({ paperId: page.id, message: warning })
          } catch (error) {
            // A missing marker is an unstamped vault. Any other read failure is logged; the pencil warning stays unset.
            if (!isMissingFileError(error)) logRuntimeError('vault.format_marker_read_failed', error)
          }
        })()
        return () => {
          cancelled = true
        }
      }, [page, page.id, page.updatedAt, panelVaultPath, workspaceReady])
      const updatePaperDraft = scaffold.patchFieldDraft
      const openIPadPaperEditor = () => {
        if (!panelVaultPath) {
          setNativePaperEditorError('This vault is not open on this device.')
          return
        }
        if (nativePaperEditorOpenBlockedRef.current) return
        nativePaperEditorOpenBlockedRef.current = true
        if (nativePaperEditorDebounceRef.current) clearTimeout(nativePaperEditorDebounceRef.current)
        nativePaperEditorDebounceRef.current = setTimeout(() => {
          nativePaperEditorOpenBlockedRef.current = false
          nativePaperEditorDebounceRef.current = null
        }, 800)
        let settled = false
        const clearSafety = () => {
          if (nativePaperEditorTickRef.current) {
            clearTimeout(nativePaperEditorTickRef.current)
            nativePaperEditorTickRef.current = null
          }
        }
        clearSafety()
        setNativePaperEditorError('Opening Apple Pencil editor…')
        nativePaperEditorTickRef.current = setTimeout(() => {
          if (settled) return
          settled = true
          setNativePaperEditorError("Couldn't reach the Apple Pencil editor. Tap to try again.")
        }, 12000)
        // A pending layout change is persisted (and awaited) first so the TOML
        // the native save guard reads agrees with the editor that opens.
        void (async () => {
          try {
            const result = await openNativePaperEditorAfterLayoutSave(
              page,
              { layoutDraft: draftField(page.id, 'layout', page.layout ?? 'grid'), vaultId: panel.vaultId, root: panelVaultPath, title, currentUserId: vaultSettings.currentUserId, selectedModel: modelConfig?.selectedModel },
              { save: () => crud.save('paper', page), open: openNativePaperEditor },
            )
            if (settled) return
            settled = true
            clearSafety()
            setNativePaperEditorError(result.canEdit ? '' : 'Open this page on an iPad to edit with Apple Pencil.')
          } catch (error) {
            if (settled) return
            settled = true
            clearSafety()
            setNativePaperEditorError(userFacingError(error, { action: 'open the Apple Pencil editor' }))
          }
        })()
      }
      return (
        <ObjectPanelRenderer
          key={panel.id}
          definition={definition}
          record={record}
          title={title}
          wrapFields={false}
          fields={
            <div className="object-form object-form-spacious page-detail">
              <FormFieldGrid>
                <ObjectFormFields
                  kind="paper"
                  record={page}
                  draft={formDraft}
                  errors={{ ...kindFormErrors('paper', page, formDraft, fieldError), projectId: projectError }}
                  disabled={!workspaceReady}
                  hiddenFields={sidecarPresence === 'absent' ? [] : ['layout']}
                  onChange={(key, next) => updatePaperDraft(key, next)}
                />
              </FormFieldGrid>
              {isIPadDeviceClass(deviceClass) ? (
                <div className="native-paper-editor-row">
                  <TextButton
                    className="native-paper-editor-button"
                    icon={<EditActionIcon size={16} />}
                    onClick={openIPadPaperEditor}
                    aria-label="Edit drawing with Apple Pencil"
                  >
                    Edit with Apple Pencil
                  </TextButton>
                  <TextButton
                    className="native-paper-editor-button"
                    icon={<Table2 size={16} />}
                    onClick={() => setRowsPreviewOpen(true)}
                    aria-expanded={rowsPreviewOpen}
                    aria-controls={`page-extracted-rows-${page.id}`}
                  >
                    View Extracted Rows
                  </TextButton>
                  {nativePaperEditorError ? <small className="dock-error">{nativePaperEditorError}</small> : null}
                </div>
              ) : (
                <div className="native-paper-editor-row">
                  <TextButton
                    className="native-paper-editor-button"
                    icon={<Eye size={16} />}
                    onClick={() => setReadOnlyDrawingOpen(true)}
                    aria-expanded={readOnlyDrawingOpen}
                    aria-controls={`page-drawing-viewer-${page.id}`}
                  >
                    View Drawing
                  </TextButton>
                  <TextButton
                    className="native-paper-editor-button"
                    icon={<Table2 size={16} />}
                    onClick={() => setRowsPreviewOpen(true)}
                    aria-expanded={rowsPreviewOpen}
                    aria-controls={`page-extracted-rows-${page.id}`}
                  >
                    View Extracted Rows
                  </TextButton>
                  <p className="panel-help-text">{paperInkViewOnlyText(deviceClass)}</p>
                </div>
              )}
              {isIPadDeviceClass(deviceClass) ? (
                <PaperInkViewer document={visibleInkDocument} status={sidecarInkStatus} />
              ) : readOnlyDrawingOpen ? (
                <PaperInkViewer
                  className="page-ink-viewer-read-only"
                  document={visibleInkDocument}
                  id={`page-drawing-viewer-${page.id}`}
                  status={sidecarInkStatus}
                  headerAction={
                    <button
                      type="button"
                      className="button-base button-icon-inline button-x page-ink-viewer-close"
                      aria-label="Close drawing viewer"
                      onClick={() => setReadOnlyDrawingOpen(false)}
                    >
                      <X aria-hidden="true" />
                    </button>
                  }
                />
              ) : null}
              {rowsPreviewOpen ? (
                <section id={`page-extracted-rows-${page.id}`} className="page-extracted-rows-panel" aria-label="Extracted rows">
                  <div className="page-extracted-rows-header">
                    <strong>Extracted Rows</strong>
                    <button
                      type="button"
                      className="button-base button-icon-inline button-x page-extracted-rows-close"
                      aria-label="Close extracted rows"
                      onClick={() => setRowsPreviewOpen(false)}
                    >
                      <X aria-hidden="true" />
                    </button>
                  </div>
                  <PaperRowsPreview rows={visibleInkDocument.rows} summarize={(row, index) => paperRowObjectViewSummary(row, index, { personNamesForIds })} />
                </section>
              ) : null}
            </div>
          }
          relatedSections={<RelatedObjectSections parentKind="paper" parentId={page.id} sections={relatedSectionModels} />}
          {...scaffold.panelChrome}
          disabled={!workspaceReady || !mutationReady}
          saveError={scaffold.saveError(paperLoadError)}
          actions={scaffold.headerActions({ title, editorState: paperEditorState(page) })}
        />
      )
}
