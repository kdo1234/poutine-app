import { useCallback, useEffect, useMemo, useState } from 'react'
import { UserMinus } from 'lucide-react'
import { personDisplayName } from '../app/appHelpers'
import { useRecordActions } from '../app/contexts/RecordActionsContextHooks'
import { useReadModel } from '../app/readModel/useReadModel'
import { useReadModelQuery, useReadModelView } from '../app/readModel/hooks'
import { referenceSearchesFor } from '../app/referenceOptionSearch'
import { setTrackerPersonMapping, trackerPeopleMappingRows, type TrackerPeopleMappingRow } from '../app/trackerMirrorPeopleMapping'
import { trackerLabel } from '../domain/trackerMirror/mirrorConflicts'
import { mirrorTrackerAccountKey, trackerConnectionId } from '../domain/trackerMirror/mirrorLinks'
import type { MirrorLink, TrackerProjectPerson } from '../domain/trackerMirror/mirrorTypes'
import { errorMessage } from '../domain/errors'
import { loadTrackerConnector } from '../services/trackerMirror/connectorRegistry'
import { relayTrackerTransport } from '../services/trackerMirror/trackerRelayTransport'
import { DynamicPickerInput } from './DynamicPickerInput'
import { TextButton } from './TextButton'
import { StatusLine } from './FormAtoms'
import { uniqueSorted } from '../domain/uniqueSorted'

/**
 * One link's people mapping (docs/ui-component-strategy.md "Tracker Mirror
 * Settings"; docs/tracker-mirror.md "GitLab" → "People"): the tracker
 * project's people (GitLab members: name, @username — no emails for a
 * non-admin) next to the Poutine person each one is mapped to. Mapping picks a
 * person with the shared person picker (`DynamicPickerInput` over the read
 * model; the pick stores the person's id, KIND-3) and stores the tracker user
 * id on that person (`setTrackerPersonMapping`). The token user and people
 * with a public email are matched by email automatically and show up here
 * mapped once the mirror has seen them. Runner device only (needs the token).
 */
export function TrackerMirrorPeopleMapping({ link, vaultPath }: { link: MirrorLink; vaultPath: string }) {
  const { primary: readModel } = useReadModel()
  const personSearch = referenceSearchesFor(useReadModelView()).forKind('person')
  const { saveObjectMutation } = useRecordActions()
  const [members, setMembers] = useState<TrackerProjectPerson[] | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null)
  const accounts = useReadModelQuery('personTrackerAccounts', { prefix: mirrorTrackerAccountKey(link, '') })
  const rows = useMemo(() => (members ? trackerPeopleMappingRows(link, members, accounts.data ?? []) : []), [accounts.data, link, members])
  const mappedIds = useMemo(() => uniqueSorted(rows.map((row) => row.personId).filter((id): id is string => Boolean(id))), [rows])
  const mappedPeople = useReadModelQuery('personCandidatesByIds', mappedIds.length > 0 ? { ids: mappedIds } : null)
  const personName = useCallback((id: string) => {
    const person = mappedPeople.data?.find((candidate) => candidate.id === id)
    return person ? personDisplayName(person) || id : id
  }, [mappedPeople.data])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const pending = (async () => {
        const transport = relayTrackerTransport(trackerConnectionId(link))
        const connector = transport ? await loadTrackerConnector(link.tracker, transport) : null
        if (!connector?.listPeople) throw new Error(`${trackerLabel(link.tracker)} people cannot be listed on this device.`)
        return connector.listPeople(link)
      })()
      let people: Awaited<typeof pending>
      try {
        people = await pending
      } catch (error: unknown) {
        if (!cancelled) setMessage({ error: true, text: errorMessage(error) })
        return
      }
      if (!cancelled) setMembers(people)
    })()
    return () => { cancelled = true }
  }, [link])

  const save = async (row: TrackerPeopleMappingRow, personId: string | null) => {
    setBusy(row.externalId)
    setMessage(null)
    try {
      await setTrackerPersonMapping({ vaultPath, readModel, saveObjectMutation }, link, row.externalId, personId)
      setDrafts((current) => ({ ...current, [row.externalId]: '' }))
      setMessage({ error: false, text: personId ? `${row.name} is mapped to ${personName(personId)}; the next full sync assigns their tasks.` : `${row.name} is no longer mapped.` })
    } catch (error) {
      setMessage({ error: true, text: errorMessage(error) })
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="settings-inline-section tracker-people-mapping" aria-label={`${trackerLabel(link.tracker)} people`}>
      <small className="settings-muted">
        {trackerLabel(link.tracker)} shows Poutine no emails for most people, so pick the Poutine person for each one. The {trackerLabel(link.tracker)} user id is stored
        on that person; names are only shown here. You and people with a public email are matched by email automatically.
      </small>
      {members === null && !message ? <small className="settings-muted">Loading {trackerLabel(link.tracker)} people…</small> : null}
      {rows.length > 0 ? (
        <ul className="tracker-people-list" aria-label={`${trackerLabel(link.tracker)} project people`}>
          {rows.map((row) => (
            <li key={row.externalId} className="tracker-people-row" aria-label={row.name}>
              <span className="tracker-people-member">
                <strong>{row.name}</strong>
                <small className="settings-muted">{[row.handle ? `@${row.handle}` : '', row.isSelf ? 'you' : ''].filter(Boolean).join(' · ')}</small>
              </span>
              {row.personId ? (
                <span className="tracker-people-person">
                  <span>{personName(row.personId)}</span>
                  <TextButton variant="subtle" icon={<UserMinus size={14} aria-hidden="true" />} disabled={busy !== ''} onClick={() => void save(row, null)}>Unmap</TextButton>
                </span>
              ) : (
                <DynamicPickerInput
                  aria-label={`Poutine person for ${row.name}`}
                  className="settings-text-input"
                  placeholder="Pick the Poutine person…"
                  referenceSearch={personSearch}
                  value={drafts[row.externalId] ?? ''}
                  disabled={busy !== ''}
                  onChange={(value) => setDrafts((current) => ({ ...current, [row.externalId]: value }))}
                  onReferencePick={(person) => void save(row, person.id)}
                />
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {members !== null && rows.length === 0 ? <small className="settings-muted">The {trackerLabel(link.tracker)} project lists nobody.</small> : null}
      {message ? <StatusLine error={message.error} role={message.error ? 'alert' : 'status'}>{message.text}</StatusLine> : null}
    </div>
  )
}
