import { useMemo, type ReactNode } from 'react'
import { mutationSucceeded } from '../../app/objectMutationCoordinator'
import { useRecordActions } from '../../app/contexts/RecordActionsContextHooks'
import { useVaultDrafts } from '../../app/contexts/VaultDraftsContextHooks'
import { useVaultRecords } from '../../app/contexts/VaultRecordsHooks'
import { useVaultSettings } from '../../app/contexts/VaultSettingsContextHooks'
import { useWorkspace } from '../../app/contexts/WorkspaceContextHooks'
import { peopleDirectoryLookupDeps, requestPeopleDirectoryLookup } from '../../app/peopleDirectoryLookups'
import { usePeopleDirectoryStatus } from '../../app/peopleDirectoryLookupStatus'
import { countOtherPeopleNamed } from '../../app/personDirectory'
import { personNameForIdFromReadModel } from '../../app/personReferenceReadModel'
import { useReadModelView } from '../../app/readModel/hooks'
import { useLazyWorkspaceObject } from '../../app/useLazyWorkspaceObject'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { detachPeopleDirectory } from '../../domain/peopleDirectoryMapping'
import { sharedEmailDuplicates } from '../../domain/personDuplicateSuggestions'
import { personEmails } from '../../domain/personRecord'
import type { PersonRecord } from '../../domain/types'
import { vaultSettingsKeyFor } from '../../services/vaultSettings'
import { PersonContactFields } from '../PersonContactFields'
import type { WidgetProps } from './widgetTypes'
import { nowDate } from '../../domain/dateKeys'

/**
 * The person's contact section: email, organization, title and phone. These save directly through
 * `onSave` and skip drafts (the fields are `writer = "machine"` to the generic save). The panel
 * loads the same object; this reads it once more for the saved person.
 */
export default function PersonContactWidget({ record, recordId, disabled }: WidgetProps<'person'>): ReactNode {
  const { objectRepository } = useWorkspace()
  const { isWorkspaceObjectPersisted } = useVaultRecords()
  const { saveObjectMutation, personMergePeople } = useRecordActions()
  const { vaultSettings, vaultPath } = useVaultSettings()
  const readModel = useReadModelView()
  const { draftField } = useVaultDrafts()
  const persisted = isWorkspaceObjectPersisted(recordId)
  const lazyPerson = useLazyWorkspaceObject<PersonRecord>(objectRepository, 'person', recordId, { enabled: persisted })
  const savedPerson = persisted && lazyPerson.status === 'loaded' ? lazyPerson.object : undefined
  const vaultKey = vaultSettingsKeyFor(vaultSettings, vaultPath)
  const directoryStatus = usePeopleDirectoryStatus(vaultKey, recordId)
  // The draft name, falling back to the record the panel shows (the saved person, or its summary while loading).
  const fullName = [draftField(recordId, 'firstName', record.firstName ?? ''), draftField(recordId, 'lastName', record.lastName ?? '')]
    .map((part) => part.trim()).filter(Boolean).join(' ')
  const otherPeopleWithSameName = useMemo(() => countOtherPeopleNamed(readModel, recordId, fullName), [readModel, recordId, fullName])
  // Same-address people are only a suggestion; Merge runs the manual merge (FR69, FR70).
  const possibleDuplicates = savedPerson
    ? sharedEmailDuplicates(recordId, personEmails(savedPerson), (email) => readModel.read('personIdsForEmail', { email }) ?? null)
      .flatMap(({ email, personIds }) => personIds.map((id) => ({ personId: id, name: personNameForIdFromReadModel(readModel, id), email })))
    : []
  const savePersonRecord = async (next: PersonRecord, previous: PersonRecord) => {
    const report = await saveObjectMutation({ kind: 'person', object: next, previous, source: 'orchestrator', errorPath: vaultPathForObject('person', next.id) })
    return mutationSucceeded(report)
  }
  const lookUpEmail = (lookupPersonId: string, email: string) => requestPeopleDirectoryLookup({ personId: lookupPersonId, email, immediate: true }, peopleDirectoryLookupDeps({
    vaultPath,
    vaultKey,
    getObject: (kind, id) => objectRepository.getObject(kind, id),
    savePerson: savePersonRecord,
  }))
  const allowDirectory = async (origin: string, email: string) => {
    const { askPeopleDirectoryConsent } = await import('../../services/consentStore')
    if (!(await askPeopleDirectoryConsent(vaultKey, origin))) return
    lookUpEmail(recordId, email)
  }
  return (
    <PersonContactFields
      person={savedPerson}
      vaultPath={vaultPath}
      disabled={disabled}
      status={directoryStatus}
      otherPeopleWithSameName={otherPeopleWithSameName}
      possibleDuplicates={possibleDuplicates}
      onMergeDuplicate={(otherId) => void personMergePeople([recordId, otherId])}
      onSave={savePersonRecord}
      onEmailEntered={lookUpEmail}
      onAllowDirectory={(origin, email) => void allowDirectory(origin, email)}
      onDetach={() => {
        if (!savedPerson) return
        const { person: detached, changed } = detachPeopleDirectory(savedPerson, nowDate().toISOString())
        if (changed) void savePersonRecord(detached, savedPerson)
      }}
    />
  )
}
