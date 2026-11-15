import { Suspense, type ReactNode } from 'react'
import { ObjectPanelRenderer } from './ObjectPanelRenderer'
import { useSchemaObjectPanel } from './useSchemaObjectPanel'
import { MetadataGrid, PanelSection } from './ObjectPanelShared'
import { MarkdownBodyEditor } from './lazyEditors'
import { kindFormDraft, kindFormErrors } from '../app/objectFormModel'
import { objectPanelDefinition } from '../domain/objectPanelDefinitions'
import { createBlankReportRecord } from '../domain/routineCreation'
import { markdownContentHash } from '../domain/markdownRevision'
import { reportCompareTargetId, reportMetadataRows, reportPanelModel, reportReadsSummary, reportRoutineLabel } from '../app/reportPanelModel'
import { loadRoutineRunHistory } from '../app/routineReadModel'
import { routineRunStatusChip } from '../domain/routineRunChips'
import { PreviewMetaPills } from './PreviewMetaPills'
import { routineNameLabel } from '../domain/liveObjectLabel'
import { missingObjectLabel } from '../domain/liveObjectLabel'
import { useReadModelView } from '../app/readModel/hooks'
import type { WorkspacePanel } from '../app/types'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { useVaultRecords } from '../app/contexts/VaultRecordsHooks'
import { useVaultSettings } from '../app/contexts/VaultSettingsContextHooks'
import { useRecordActions } from '../app/contexts/RecordActionsContextHooks'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import { usePanelKit } from '../app/contexts/PanelHelpersContextHooks'
import { openObjectAction } from '../app/actions/objectActions'

export function ReportObjectPanel({ panel }: { panel: Extract<WorkspacePanel, { type: 'report' }> }): ReactNode {
  const { vaultPath } = useVaultSettings()
  const { draftField, editorStates: { report: reportEditorState } } = useVaultDrafts()
  const { byId: { report: reportById, routine: routineById } } = useVaultRecords()
  const readModel = useReadModelView(panel.vaultId)
  const { navActions, openReportComparePanel } = useNavigation()
  const { objectReferenceLabel } = usePanelKit()
  const { crud } = useRecordActions()
  const scaffold = useSchemaObjectPanel({
    kind: 'report',
    panel,
    objectId: panel.reportId,
    blankRecord: () => reportById.get(panel.reportId) ?? createBlankReportRecord({ id: panel.reportId }),
  })
  const { record, mutationReady, fieldError } = scaffold
  const model = reportPanelModel(record, { draftField })
  const draft = kindFormDraft('report', record, draftField)
  const title = model.title
  const knownSchedule = record.routineId ? routineById.get(record.routineId) : undefined
  const readLabel = reportRoutineLabel(readModel, record.routineId, knownSchedule?.name)
  const scheduleLabel = readLabel === missingObjectLabel
    ? readLabel
    : knownSchedule
      ? routineNameLabel(knownSchedule, record.routineId ?? '')
      : readLabel
  const readsSummary = reportReadsSummary(record)
  const compareTargetId = reportCompareTargetId(loadRoutineRunHistory(readModel, record.routineId ?? '').rows, record.id)
  return (
    <ObjectPanelRenderer
      key={panel.id}
      definition={objectPanelDefinition('report')}
      record={record}
      title={title}
      draft={draft}
      errors={kindFormErrors('report', record, draft, fieldError)}
      disabled={!mutationReady}
      onChange={scaffold.patchFieldDraft}
      relatedSections={
        <div className="report-detail">
          <PanelSection className="object-tab-panel report-run-header">
            <PreviewMetaPills items={[routineRunStatusChip(record.status)]} />
          </PanelSection>
          <PanelSection className="object-tab-panel metadata-grid">
            <MetadataGrid rows={reportMetadataRows(record, scheduleLabel, readsSummary)} className={null} />
          </PanelSection>
          <PanelSection className="object-tab-panel">
            <Suspense fallback={<pre className="lazy-panel-placeholder">{model.body}</pre>}>
              <MarkdownBodyEditor
                ariaLabel="Report body"
                disabled
                noteId={record.id}
                vaultPath={vaultPath}
                value={model.body}
                valueRevision={0}
                valueHash={markdownContentHash(model.body)}
                onOpenObjectReference={(id, mode) => openObjectAction(navActions, id, mode)}
                objectReferenceLabel={objectReferenceLabel}
                onChange={() => undefined}
              />
            </Suspense>
          </PanelSection>
        </div>
      }
      {...scaffold.panelChrome}
      saveError={scaffold.saveError(scaffold.lazyLoadError ?? '')}
      actions={scaffold.headerActions({
        title,
        editorState: reportEditorState(record),
        // UI-3: "Copy to note" is the report's kind command (object-actions.yaml `copyToNote`,
        // listed by kinds/report.kind.toml), rendered in the panel header's actions.
        commands: {
          openRoutine: {
            available: Boolean(knownSchedule),
            onClick: () => openObjectAction(navActions, { kind: 'routine', id: record.routineId ?? '' }),
          },
          compare: {
            available: Boolean(compareTargetId),
            onClick: () => { if (compareTargetId) openReportComparePanel(compareTargetId, record.id) },
          },
          copyToNote: {
            available: Boolean(model.body.trim()),
            onClick: () => { void crud.create('note', { display: `# ${title}\n\n${model.body}` }) },
          },
        },
      })}
    />
  )
}
