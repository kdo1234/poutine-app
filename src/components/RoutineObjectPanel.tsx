import { useEffect, useState, type ReactNode } from 'react'
import { ObjectPanelRenderer } from './ObjectPanelRenderer'
import { useSchemaObjectPanel } from './useSchemaObjectPanel'
import { MetadataGrid, PanelSection } from './ObjectPanelShared'
import { CheckboxInput, StatusLine, ToggleInput } from './FormAtoms'
import { SectionGroup } from './SectionStack'
import { TextButton } from './TextButton'
import { kindFormDraft, kindFormErrors } from '../app/objectFormModel'
import { objectPanelDefinition } from '../domain/objectPanelDefinitions'
import { routineWriteApprovalNote } from '../domain/chatToolApproval'
import { createBlankRoutineRecord } from '../domain/routineCreation'
import { routineNameLabel } from '../domain/liveObjectLabel'
import { routineCanRequestRun, routineCanRunNow, routinePanelModel, routineRunRequestLabel, routinePhoneSummaryRows, routineRunHistoryEmptyLabel, routineRunHistoryItems, routineRunHistoryMore, routineRunHistoryReadLimit, routineRunNowMessage, routineRunnerTimeZone, routineRunsOnChoice } from '../app/routinePanelModel'
import { useRoutineRunBodies } from '../app/useRoutineRunBodies'
import { useWorkspace } from '../app/contexts/WorkspaceContextHooks'
import { useRoutineDeviceDirectory } from '../app/useRoutineDeviceDirectory'
import { useProviderKeyStatus } from '../app/useProviderKeyStatus'
import { routineLocalDeviceId } from '../app/routineDevices'
import { loadRoutineRunHistory } from '../app/routineReadModel'
import { previewRoutineInput, runRoutineNow } from '../app/routineRunNow'
import { routineReadScopes, toggledRoutineReads } from '../domain/routineReads'
import type { RoutineInputPreview } from '../services/routineService'
import { useMountedVaultRuntimes } from '../app/contexts/MountedVaultRuntimesHooks'
import { useVaultSettings } from '../app/contexts/VaultSettingsContextHooks'
import type { WorkspacePanel } from '../app/types'
import { usePanelKit } from '../app/contexts/PanelHelpersContextHooks'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { useVaultRecords } from '../app/contexts/VaultRecordsHooks'
import { useReadModelView } from '../app/readModel/hooks'
import { bindRoutinePanelVault } from '../app/orchestrators/routinePanelVaults'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import { useOptionalModelConfig } from '../app/contexts/ModelConfigContextHooks'
import { defaultModelForDeviceClass } from '../app/appState'
import { getDeviceClass } from '../app/deviceClass'
import { reportUiPromiseFailure } from '../app/appNoticeStore'
import { nowDate } from '../domain/dateKeys'
import { openObjectAction } from '../app/actions/objectActions'



export function RoutineObjectPanel({ panel }: { panel: Extract<WorkspacePanel, { type: 'routine' }> }): ReactNode {
  const { renderRelatedSection } = usePanelKit()
  const { vaultPath } = useVaultSettings()
  const runtimes = useMountedVaultRuntimes()
  const [runNowPending, setRunNowPending] = useState(false)
  const [runNowMessage, setRunNowMessage] = useState('')
  const [showAllRuns, setShowAllRuns] = useState(false)
  const [inputPreview, setInputPreview] = useState<RoutineInputPreview | 'unavailable' | null>(null)
  const readModel = useReadModelView(panel.vaultId)
  useEffect(() => {
    const namedVaultId = panel.vaultId !== runtimes.primaryVaultId ? panel.vaultId : undefined
    bindRoutinePanelVault(panel.routineId, namedVaultId, (vaultId, saved) => {
      const runtime = runtimes.runtimes.get(vaultId)
      if (!runtime) return 'missing'
      return runtime.writeCoordinator.saveObject(runtime.path, 'routine', saved)
    })
    return () => bindRoutinePanelVault(panel.routineId, undefined)
  }, [panel.routineId, panel.vaultId, runtimes.primaryVaultId, runtimes])
  const { draftField, editorStates: { routine: routineEditorState } } = useVaultDrafts()
  const { byId: { routine: routineById } } = useVaultRecords()
  const { navActions, openReportComparePanel } = useNavigation()
  const scaffold = useSchemaObjectPanel({
    kind: 'routine',
    panel,
    objectId: panel.routineId,
    blankRecord: () => routineById.get(panel.routineId) ?? createBlankRoutineRecord({ id: panel.routineId }),
  })
  const { record, persisted, mutationReady, fieldError } = scaffold
  const deviceDirectory = useRoutineDeviceDirectory()
  const localDeviceId = routineLocalDeviceId()
  const latestRuns = persisted ? loadRoutineRunHistory(readModel, record.id) : undefined
  // "Show all" reads every kept run; the newest 10 stay listed until that read answers.
  const allRuns = showAllRuns && latestRuns ? loadRoutineRunHistory(readModel, record.id, routineRunHistoryReadLimit(true, latestRuns)) : undefined
  const runHistory = allRuns && !allRuns.loading ? allRuns : latestRuns
  // The runner's default model (routineRuntime: the app's selected model); the label uses its resolver.
  const defaultModel = useOptionalModelConfig()?.selectedModel ?? defaultModelForDeviceClass(getDeviceClass())
  const providerKeyStatus = useProviderKeyStatus()
  const runsHere = routineCanRunNow(record, localDeviceId)
  const draftRunsOn = String(draftField(record.id, 'runsOnDeviceId', record.runsOnDeviceId ?? '') ?? '')
  const runnerTimeZone = routineRunnerTimeZone(draftRunsOn, localDeviceId, deviceDirectory)
  const draftRunsOnChoice = routineRunsOnChoice(draftRunsOn, deviceDirectory)
  const runnerName = draftRunsOnChoice.editable ? draftRunsOnChoice.options.find((option) => option.id === draftRunsOnChoice.value)?.name ?? '' : ''
  const model = routinePanelModel(record, {
    ...(runnerName ? { runnerName } : {}),
    draftField,
    lastRun: runHistory?.rows[0],
    defaultModel,
    providerKeyStatus,
    runsHere,
    ...(runnerTimeZone === undefined ? {} : { runnerTimeZone }),
  })
  const runsOn = draftRunsOnChoice
  const runsOnLabels = new Map<string, string>(runsOn.editable ? [['', 'Choose a device…'], ...runsOn.options.map((option) => [option.id, option.name] as [string, string])] : [])
  const { objectRepository } = useWorkspace()
  const runBodies = useRoutineRunBodies(objectRepository, (runHistory?.rows ?? []).map((row) => row.id))
  // The routine is registered per vault path. A routine open from a second vault must
  // run on that vault; the window's settings path is the primary, used only when this
  // panel names no vault.
  const routineVaultPath = panel.vaultId ? runtimes.runtimes.get(panel.vaultId)?.path : vaultPath
  const requestsRun = persisted && routineCanRequestRun(record, localDeviceId)
  const runRequestLabel = requestsRun ? routineRunRequestLabel({ runRequestedAt: String(draftField(record.id, 'runRequestedAt', record.runRequestedAt ?? '') ?? '') }, runHistory?.rows[0], runnerName) : ''
  // K4: the phone never runs a routine; it asks the routine's Mac, which runs the request once.
  const requestRunOnMac = () => scaffold.patchFieldDraft('runRequestedAt', nowDate().toISOString())
  const showInputPreview = () => {
    void (async () => {
      try {
        setInputPreview(routineVaultPath ? await previewRoutineInput(routineVaultPath, record.id) ?? 'unavailable' : 'unavailable')
      } catch (error) {
        reportUiPromiseFailure(error)
      }
    })()
  }
  const runNow = () => {
    if (!routineVaultPath) {
      setRunNowMessage('This vault is not open on this device.')
      return
    }
    setRunNowPending(true)
    setRunNowMessage('')
    void (async () => {
      try {
        setRunNowMessage(routineRunNowMessage(await runRoutineNow(routineVaultPath, record.id)))
      } catch (error) {
        reportUiPromiseFailure(error)
      } finally {
        setRunNowPending(false)
      }
    })()
  }
  const runHistoryItems = routineRunHistoryItems(
    runHistory?.rows ?? [],
    (reportId, mode) => openObjectAction(navActions, { kind: 'report', id: reportId }, mode),
    { id: record.id, label: routineNameLabel(record, record.id) },
    { bodies: runBodies, compare: openReportComparePanel, ...(persisted && runsHere ? { retry: runNow } : requestsRun && !runRequestLabel ? { retry: requestRunOnMac } : {}) },
  )
  const title = model.title
  const writeNote = routineWriteApprovalNote({
    actionType: String(model.draft.actionType ?? record.actionType),
    writeApproval: String(model.draft.writeApproval ?? record.writeApproval ?? ''),
  })
  const updateRoutineDraft = (key: string, next: unknown) => scaffold.patchFieldDraft(key, typeof next === 'boolean' ? next : String(next))
  // B14: the iPhone shows the routine and never edits it (editing stays on the Mac); it can ask
  // the Mac to run it and open a run's report.
  if (getDeviceClass() === 'iphone') {
    return (
      <ObjectPanelRenderer
        key={panel.id}
        definition={objectPanelDefinition('routine')}
        record={record}
        title={title}
        draft={model.draft}
        errors={{}}
        disabled
        relatedSections={<>
          <PanelSection className="object-tab-panel metadata-grid routine-phone-page" aria-label="Routine">
            <MetadataGrid className={null} rows={routinePhoneSummaryRows(model, runsOn.editable ? runsOnLabels.get(runsOn.value) ?? '' : runsOn.label)} />
          </PanelSection>
          <SectionGroup>
            {renderRelatedSection({
              label: 'Recent runs',
              heading: 'Recent runs',
              items: runHistoryItems,
              emptyLabel: routineRunHistoryEmptyLabel(runHistory, ''),
              more: routineRunHistoryMore(record.id, runHistory, () => setShowAllRuns(true)),
              action: requestsRun ? (
                <TextButton variant="subtle" disabled={Boolean(runRequestLabel)} onClick={requestRunOnMac}>Run on Mac now</TextButton>
              ) : undefined,
            })}
            {runRequestLabel ? <StatusLine role="status">{runRequestLabel}</StatusLine> : null}
          </SectionGroup>
        </>}
        {...scaffold.panelChrome}
        saveError={scaffold.saveError(scaffold.lazyLoadError ?? '')}
        actions={scaffold.headerActions({ title, editorState: routineEditorState(record) })}
      />
    )
  }
  const formDraft = kindFormDraft('routine', record, draftField)
  return (
    <ObjectPanelRenderer
      key={panel.id}
      definition={objectPanelDefinition('routine')}
      record={record}
      title={title}
      draft={formDraft}
      errors={{
        ...kindFormErrors('routine', record, formDraft, fieldError),
        runsOnDeviceId: model.fieldErrors.runsOnDeviceId ?? '',
      }}
      disabled={!mutationReady}
      onChange={scaffold.patchFieldDraft}
      relatedSections={<>
        <PanelSection className="object-tab-panel routine-reads" aria-label="Reads">
          <div className="routine-reads-scopes" role="group" aria-label="What a run reads">
            {routineReadScopes.map((scope) => (
              <CheckboxInput
                key={scope.id}
                label={scope.label}
                checked={model.reads.includes(scope.id)}
                disabled={!mutationReady}
                onChange={(checked) => scaffold.patchFieldDraft('reads', toggledRoutineReads(model.reads, scope.id, checked))}
              >
                {scope.label}
              </CheckboxInput>
            ))}
          </div>
          {persisted ? (
            <TextButton variant="subtle" disabled={!mutationReady} onClick={showInputPreview}>Preview input</TextButton>
          ) : null}
          {inputPreview === 'unavailable' ? <StatusLine role="status">Preview is available on a Mac that has this vault open.</StatusLine> : null}
          {inputPreview && inputPreview !== 'unavailable' ? (
            <>
              <StatusLine role="status">{`About ${inputPreview.tokens.toLocaleString()} tokens`}</StatusLine>
              <pre className="routine-input-preview" aria-label="Model input">{inputPreview.text}</pre>
            </>
          ) : null}
        </PanelSection>
        <PanelSection className="object-tab-panel metadata-grid">
          <MetadataGrid
            className={null}
            rows={[
              ['Next run', model.nextRunLabel],
              ['Last run', model.lastRunLabel],
              ['Model', model.modelLabel],
              ['Runs on', runsOn.editable ? '' : runsOn.label],
              ...(writeNote ? [['Writes', writeNote] as [string, string]] : []),
            ]}
          />
        </PanelSection>
        {/* UI-6: the run list and its Test run result are one group. */}
        <SectionGroup>
          {renderRelatedSection({
            label: 'Recent runs',
            heading: 'Recent runs',
            items: runHistoryItems,
            emptyLabel: routineRunHistoryEmptyLabel(runHistory, runNowMessage),
            more: routineRunHistoryMore(record.id, runHistory, () => setShowAllRuns(true)),
            action: persisted && runsHere ? (
              <TextButton variant="subtle" disabled={!mutationReady || runNowPending} onClick={runNow}>
                {runNowPending ? 'Running…' : 'Test run'}
              </TextButton>
            ) : requestsRun ? (
              <TextButton variant="subtle" disabled={!mutationReady || Boolean(runRequestLabel)} onClick={requestRunOnMac}>Run on Mac now</TextButton>
            ) : undefined,
          })}
          {runRequestLabel ? <StatusLine role="status">{runRequestLabel}</StatusLine> : null}
          {runNowMessage && runHistoryItems.length ? <StatusLine role="status">{runNowMessage}</StatusLine> : null}
        </SectionGroup>
      </>}
      {...scaffold.panelChrome}
      saveError={scaffold.saveError(scaffold.lazyLoadError ?? '')}
      actions={<>
        <ToggleInput label={model.draft.enabled === true ? 'On' : 'Off'} checked={model.draft.enabled === true} disabled={!mutationReady} onChange={(next) => updateRoutineDraft('enabled', next)} />
        {scaffold.headerActions({ title, editorState: routineEditorState(record) })}
      </>}
    />
  )
}
