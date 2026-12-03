import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { CheckCircle2, CircleAlert, CircleDashed, CircleSlash, Download, Plus } from 'lucide-react'
import { RefreshActionIcon } from '../ActionIcons'
import { personDisplayName, personNameFromParts } from '../../app/appHelpers'
import { useSession } from '../../app/contexts/SessionContextHooks'
import { useVaultRecords } from '../../app/contexts/VaultRecordsHooks'
import { useRecordActions } from '../../app/contexts/RecordActionsContextHooks'
import { useVaultSettings } from '../../app/contexts/VaultSettingsContextHooks'
import { useDeviceClass } from '../../app/deviceClassContext'
import { isMobileDeviceClass } from '../../app/deviceClass'
import { buildFirstRunSetupModel, type FirstRunCheckStatus, type FirstRunProbeStatus, type FirstRunSetupCheck } from '../../app/firstRunSetup'
import { noVaultSelectedLabel } from '../../domain/vaultSelection'
import { vaultWriteErrorEntry } from '../../services/vaultFileErrorMessage'
import { createRandomPersonId } from '../../domain/personIds'
import { objectSchemas, validateObjectFields } from '../../domain/objectSchemas'
import { generatedObjectSchemas } from '../../domain/poutineRules'
import { saveCurrentUserForVault } from '../../services/vaultIdentityService'
import { platformApi, platformMethod } from '../../platform/platformApi'
import { reportUiPromiseFailure } from '../../app/appNoticeStore'
import { ApiKeysSettings } from '../ApiKeysSettings'
import { FieldWrapRow } from '../FieldWrapRow'
import { SectionHeader } from '../FormAtoms'
import { ObjectDetailPanel } from '../ObjectDetailPanel'
import { SchemaFieldInput } from '../SchemaFieldInput'
import { schemaFieldIcon } from '../SchemaFieldIcons'
import { TextButton } from '../TextButton'
import { type WelcomePerson, persistWelcomeCurrentUser, persistWelcomePerson, visibleFirstRunSetupChecks, welcomeFirstNameForCurrentUser, welcomePeople } from './welcomePanelModel'
import { useReadModelView } from '../../app/readModel/hooks'
import { errorMessageOr } from '../../domain/errors.ts'
import { recordWithDefaults } from '../../domain/newRecord'
import { nowDate } from '../../domain/dateKeys'

const PERSON_NAME_FIELD_KEYS = new Set(['firstName', 'lastName'])

export type WelcomePanelDeps = {
  availableModelCount: number
  selectedModelLabel: string
  reindexPhase?: string
  /** The last rebuild's error, shown on the search-index row while that rebuild is the failure. */
  indexError?: string
  onChooseVault: () => Promise<void> | void
  onRebuildIndex: () => Promise<void> | void
  onRefreshModels: () => Promise<void> | void
}

const pendingProbe: FirstRunProbeStatus = { status: 'pending' }

export function WelcomePanel({ deps }: { deps: WelcomePanelDeps }): ReactNode {
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [attempted, setAttempted] = useState(false)
  const [message, setMessage] = useState('')
  const [appGroupAccess, setAppGroupAccess] = useState<FirstRunProbeStatus>(pendingProbe)
  const [gitInitialized, setGitInitialized] = useState<FirstRunProbeStatus>(pendingProbe)
  const [gitAvailable, setGitAvailable] = useState<boolean | undefined>(undefined)
  const deviceClass = useDeviceClass()
  const { setCurrentUserDraft } = useSession()
  const { vaultPath, vaultSettings, setVaultSettings, workspaceReady, showAppError } = useVaultSettings()
  const { records: { person: personRecords } } = useVaultRecords()
  const readModel = useReadModelView()
  const { saveObjectMutation } = useRecordActions()
  const fields = useMemo(() => personNameFields(), [])
  const displayName = personNameFromParts(firstName, lastName)
  // The current user by id and the people already named like the typed name: bounded
  // read-model lookups (READ-1), with the loaded records (fresher) first.
  const currentUserRows = readModel.state('personCandidatesByIds', { ids: vaultSettings.currentUserId.trim() ? [vaultSettings.currentUserId] : [] })
  const namedRows = readModel.state('personNameMatches', { query: displayName })
  const people = useMemo(
    () => welcomePeople(personRecords, [...(currentUserRows.data ?? []), ...(namedRows.data?.name ?? [])]),
    [personRecords, currentUserRows.data, namedRows.data],
  )
  const welcomeFirstName = welcomeFirstNameForCurrentUser(vaultSettings.currentUserId, people)
  const currentUserResolved = Boolean(welcomeFirstName)
  const existingPerson = people.find((person) => personDisplayName(person).trim().toLowerCase() === displayName.trim().toLowerCase())
  // A new "me" gets an opaque id minted once for this form (never derived from the name).
  const [newPersonId] = useState(() => createRandomPersonId(people.map((person) => person.id)))
  const candidateId = displayName.trim() ? existingPerson?.id ?? newPersonId : ''
  const now = nowDate().toISOString()
  const fieldErrors = validateObjectFields(objectSchemas.person, {
    id: candidateId,
    firstName: firstName.trim(),
    lastName: lastName.trim(),
    createdAt: existingPerson?.createdAt ?? now,
    updatedAt: now,
  })
  const setupModel = buildFirstRunSetupModel({
    vaultPath,
    workspaceReady,
    // The index is ready once it answers; still loading is not reported as a failed check.
    workspaceIndexReady: currentUserRows.status !== 'error',
    reindexPhase: deps.reindexPhase,
    indexError: deps.indexError,
    currentUserId: vaultSettings.currentUserId,
    currentUserResolved,
    availableModelCount: deps.availableModelCount,
    selectedModelLabel: deps.selectedModelLabel,
    deviceClass,
    appGroupAccess,
    gitInitialized,
    gitAvailable,
  })
  const failedSetupChecks = visibleFirstRunSetupChecks(setupModel.checks)

  useEffect(() => {
    let cancelled = false
    async function checkAppGroupAccess() {
      if (!isMobileDeviceClass(deviceClass)) {
        setAppGroupAccess({ status: 'passed', detail: 'Not required on this device.' })
        return
      }
      if (!vaultPath || vaultPath === noVaultSelectedLabel) {
        setAppGroupAccess({ status: 'pending', detail: 'Choose a vault before checking mobile app group access.' })
        return
      }
      setAppGroupAccess({ status: 'pending', detail: 'Checking mobile vault container access…' })
      try {
        const api = platformApi()
        if (!api?.listDirectory) throw new Error('Mobile vault file access is unavailable.')
        await api.listDirectory(vaultPath, '')
        if (!cancelled) setAppGroupAccess({ status: 'passed', detail: 'Mobile vault container is reachable.' })
      } catch (error) {
        if (!cancelled) setAppGroupAccess({ status: 'failed', detail: errorMessageOr(error, 'Unable to access the mobile vault container.') })
      }
    }
    void checkAppGroupAccess()
    return () => { cancelled = true }
  }, [deviceClass, vaultPath])

  // IN8: whether this Mac has git at all (macOS: the Command Line Tools), once per panel.
  useEffect(() => {
    let cancelled = false
    const pending = platformMethod('gitPrerequisite')?.()
    if (pending !== undefined) void (async () => {
      let result: Awaited<typeof pending>
      try {
        result = await pending
      } catch {
        if (!cancelled) setGitAvailable(undefined)
        return
      }
      if (!cancelled) setGitAvailable(result.available)
    })()
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    let cancelled = false
    async function checkGitHistory() {
      if (!vaultPath || vaultPath === noVaultSelectedLabel) {
        setGitInitialized({ status: 'pending', detail: 'Choose a vault before checking Git.' })
        return
      }
      setGitInitialized({ status: 'pending', detail: 'Checking vault Git history…' })
      // The window reads the vault's history once it opened the vault (SEC-1: main serves it only then).
      if (!workspaceReady) return
      try {
        const api = platformApi()
        const result = api?.gitHistory
          ? await api.gitHistory(vaultPath)
          : window.poutine?.gitHistory
            ? await window.poutine.gitHistory(vaultPath)
            : null
        if (!result) throw new Error('Git history is unavailable in this app build.')
        if (!cancelled) {
          setGitInitialized(result.ok
            ? { status: 'passed', detail: 'Vault Git history is available.' }
            : { status: 'failed', detail: result.reason || 'Vault Git history is not available yet.' })
        }
      } catch (error) {
        if (!cancelled) setGitInitialized({ status: 'failed', detail: errorMessageOr(error, 'Unable to check vault Git history.') })
      }
    }
    void checkGitHistory()
    return () => { cancelled = true }
  }, [vaultPath, workspaceReady])

  const addCurrentUser = async () => {
    setAttempted(true)
    setMessage('')
    if (!workspaceReady) return
    if (!candidateId || fieldErrors.firstName || fieldErrors.lastName) return
    const person: WelcomePerson = existingPerson ?? {
      id: candidateId,
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      createdAt: now,
    }
    const label = personDisplayName(person)
    try {
      if (!existingPerson) {
        await persistWelcomePerson({
          person: recordWithDefaults('person', { ...person, updatedAt: now, pinned: false }),
          saveObjectMutation,
        })
      }
      const nextSettings = await persistWelcomeCurrentUser({ vaultPath, vaultSettings, personId: person.id, saveCurrentUserForVault })
      setVaultSettings(nextSettings)
      setCurrentUserDraft(label)
      setMessage(`${label} is now the current user.`)
    } catch (error) {
      showAppError(vaultWriteErrorEntry('settings/settings.yaml', error, 'current-user-save-failed'), { supersedes: 'save' })
    }
  }

  return (
    <ObjectDetailPanel title="Welcome" className="welcome-panel" bodyRole="scroll">
      <div className="settings-content welcome-panel-content">
        <ApiKeysSettings promptOnly />
        {failedSetupChecks.length > 0 ? (
          <section className="settings-section welcome-section">
            <SectionHeader title="First-Run Setup" />
            <div className="first-run-checklist" role="list" aria-label="First-run setup checks">
              {failedSetupChecks.map((check) => (
                <FirstRunSetupCheckRow
                  key={check.id}
                  check={check}
                  onChooseVault={deps.onChooseVault}
                  onRebuildIndex={deps.onRebuildIndex}
                  onSetCurrentPerson={() => {
                    const input = document.querySelector<HTMLInputElement>('input[aria-label="First"]')
                    input?.focus()
                  }}
                  onRefreshModels={deps.onRefreshModels}
                />
              ))}
            </div>
            <span className="welcome-status">
              {failedSetupChecks.length === 1 ? '1 setup issue needs attention.' : `${failedSetupChecks.length} setup issues need attention.`}
            </span>
          </section>
        ) : null}
        {welcomeFirstName ? (
          <section className="settings-section welcome-section">
            <SectionHeader title={`Hi ${welcomeFirstName}.`} />
          </section>
        ) : (
          <section className="settings-section welcome-section">
            <SectionHeader title="Add Yourself" />
            <FieldWrapRow>
              {fields.map((field) => {
                const value = field.key === 'firstName' ? firstName : lastName
                const error = attempted ? fieldErrors[field.key] ?? '' : ''
                return (
                  <SchemaFieldInput
                    key={field.key}
                    field={field}
                    value={value}
                    disabled={!workspaceReady}
                    error={error}
                    icon={schemaFieldIcon(field, value)}
                    onChange={(next) => {
                      const value = String(next)
                      if (field.key === 'firstName') setFirstName(value)
                      else setLastName(value)
                    }}
                  />
                )
              })}
            </FieldWrapRow>
            <div className="welcome-actions">
              <TextButton disabled={!workspaceReady || !displayName.trim()} onClick={() => void addCurrentUser()}>
                <Plus size={14} />
                Add
              </TextButton>
              {message ? <span className="welcome-status">{message}</span> : null}
            </div>
          </section>
        )}
        <section className="settings-section welcome-section">
          <SectionHeader title="About this app" />
          <p className="welcome-copy">Create Tasks, Notes, Chats, Transcripts, Papers, Sources, and more using the left sidebar menu.</p>
        </section>
      </div>
    </ObjectDetailPanel>
  )
}

function FirstRunSetupCheckRow({
  check,
  onChooseVault,
  onRebuildIndex,
  onSetCurrentPerson,
  onRefreshModels,
}: {
  check: FirstRunSetupCheck
  onChooseVault: () => Promise<void> | void
  onRebuildIndex: () => Promise<void> | void
  onSetCurrentPerson: () => void
  onRefreshModels: () => Promise<void> | void
}) {
  const action = actionForCheck(check, { onChooseVault, onRebuildIndex, onSetCurrentPerson, onRefreshModels })
  return (
    <div className="first-run-check" role="listitem" data-status={check.status}>
      <span className="first-run-check-icon" aria-hidden="true">{statusIcon(check.status)}</span>
      <span className="first-run-check-copy">
        <strong>{check.label}</strong>
        {/* X7: the icon's status is said in words too. */}
        <span className="sr-only">{firstRunCheckStatusLabels[check.status]}</span>
        <small>{check.detail}</small>
      </span>
      {action ? (
        <TextButton onClick={() => void action.onClick()}>
          {action.icon}
          {action.label}
        </TextButton>
      ) : null}
    </div>
  )
}

const firstRunCheckStatusLabels: Record<FirstRunCheckStatus, string> = {
  passed: 'Passed',
  pending: 'Not checked yet',
  failed: 'Needs attention',
  skipped: 'Skipped',
}

function statusIcon(status: FirstRunCheckStatus) {
  if (status === 'passed') return <CheckCircle2 size={16} />
  if (status === 'failed') return <CircleAlert size={16} />
  if (status === 'skipped') return <CircleSlash size={16} />
  return <CircleDashed size={16} />
}

function actionForCheck(
  check: FirstRunSetupCheck,
  handlers: {
    onChooseVault: () => Promise<void> | void
    onRebuildIndex: () => Promise<void> | void
    onSetCurrentPerson: () => void
    onRefreshModels: () => Promise<void> | void
  },
) {
  if (!check.actionId) return null
  if (check.actionId === 'chooseVault') return { label: 'Choose', icon: <Plus size={14} />, onClick: handlers.onChooseVault }
  if (check.actionId === 'rebuildIndex') return { label: 'Rebuild', icon: <RefreshActionIcon size={14} />, onClick: handlers.onRebuildIndex }
  if (check.actionId === 'setCurrentPerson') return { label: 'Set', icon: <Plus size={14} />, onClick: handlers.onSetCurrentPerson }
  if (check.actionId === 'installCommandLineTools') return { label: 'Install Command Line Tools', icon: <Download size={14} />, onClick: () => { void platformMethod('installCommandLineTools')?.().catch((error: unknown) => { reportUiPromiseFailure(error) }) } }
  return { label: 'Refresh', icon: <RefreshActionIcon size={14} />, onClick: handlers.onRefreshModels }
}

function personNameFields() {
  return ((generatedObjectSchemas.person?.fields ?? []))
    .filter((field) => PERSON_NAME_FIELD_KEYS.has(field.key))
    .map((field) => field.key === 'firstName' ? { ...field, label: 'First' } : { ...field, label: 'Last' })
    .sort((left, right) => left.ui.order - right.ui.order)
}

