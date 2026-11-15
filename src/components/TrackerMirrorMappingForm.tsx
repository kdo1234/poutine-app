import { useState } from 'react'
import { formatStatusMap, formatTeamGroups, parseStatusMap, parseTeamGroups, type TrackerMirrorMapping } from '../app/trackerMirrorMappingModel'
import type { MirrorLink } from '../domain/trackerMirror/mirrorTypes'
import { CheckboxInput, StatusLine } from './FormAtoms'
import { TextButton } from './TextButton'
import { TextInput } from './TextInput'
import { errorMessage } from '../domain/errors.ts'

/**
 * One link's mapping (docs/ui-component-strategy.md "Tracker Mirror (Jira /
 * Asana / GitLab) Settings"): tracker status → Poutine status, and for Jira the
 * Poutine team ↔ Jira group pairs used when there is no Atlassian Teams
 * field; for GitLab the status labels, the urgent label and whether the
 * server holds several assignees. Text rules live in
 * src/app/trackerMirrorMappingModel.ts.
 */
export function TrackerMirrorMappingForm({ link, onSave }: { link: MirrorLink; onSave: (mapping: TrackerMirrorMapping) => Promise<void> }) {
  const [statusText, setStatusText] = useState(() => formatStatusMap(link.statusMap))
  const [groupsText, setGroupsText] = useState(() => formatTeamGroups(link))
  const [urgentLabel, setUrgentLabel] = useState(() => (typeof link.options?.urgentLabel === 'string' ? link.options.urgentLabel : ''))
  const [multipleAssignees, setMultipleAssignees] = useState(() => link.options?.multipleAssignees === true)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null)
  const jira = link.tracker === 'jira'
  const labels = link.tracker === 'gitlab'

  const save = async () => {
    const status = parseStatusMap(statusText)
    if (!status.ok) return setMessage({ error: true, text: status.error })
    const groups = jira ? parseTeamGroups(groupsText) : null
    if (groups && !groups.ok) return setMessage({ error: true, text: groups.error })
    setBusy(true)
    try {
      await onSave({ statusMap: status.statusMap, ...(groups?.ok ? { teamGroups: groups.teamGroups } : {}), ...(labels ? { urgentLabel, multipleAssignees } : {}) })
      setMessage({ error: false, text: 'Mapping saved.' })
    } catch (error) {
      setMessage({ error: true, text: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <small className="settings-muted">
        {labels
          ? 'Status labels: label = new, open or done, separated by commas (opened = an open issue without one; closed issues are done). Empty: status::in-progress = open.'
          : <>Tracker status = new, open or done, separated by commas; other statuses follow {jira ? 'their Jira status category' : 'the tracker default'}.</>}
        {jira ? ' Team groups pair a Poutine team with a Jira group (a group-picker field) where Atlassian Teams are not used.' : ''}
      </small>
      <div className="settings-api-key-controls">
        <TextInput label="Status map" placeholder={labels ? 'workflow::doing=open, opened=new' : 'In Review=done, Blocked=new'} value={statusText} onChange={setStatusText} />
        {jira ? <TextInput label="Team groups" placeholder="Platform=platform-devs" value={groupsText} onChange={setGroupsText} /> : null}
        {labels ? <TextInput label="Urgent label" placeholder="priority::high" value={urgentLabel} onChange={setUrgentLabel} /> : null}
        {labels ? (
          <CheckboxInput label="Multiple assignees (GitLab Premium or Ultimate)" checked={multipleAssignees} onChange={setMultipleAssignees}>
            Multiple assignees
          </CheckboxInput>
        ) : null}
        <TextButton disabled={busy} onClick={() => void save()}>Save Mapping</TextButton>
      </div>
      {message ? <StatusLine error={message.error} role={message.error ? 'alert' : 'status'}>{message.text}</StatusLine> : null}
    </>
  )
}
