import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link2, Pause, Play, SlidersHorizontal, Unlink, Users } from 'lucide-react'
import { RefreshActionIcon } from './ActionIcons'
import { subscribeTrackerMirrorRuns, syncTrackerMirrorNow } from '../app/trackerMirrorControl'
import {
  trackerLinkFromDraft,
  trackerLinkScopeError,
  trackerMirrorRowModel,
  trackerMirrorRunLine,
  trackerNeedsPeopleMapping,
  trackerProjectFieldHint,
  type TrackerLinkDraft,
  type TrackerLinkDraftField,
  trackerLinkDraftFromRemote,
} from '../app/trackerMirrorSettingsModel'
import { loadRemoteSyncConfig } from '../services/remoteSyncConfig'
import { loadVaultSettings, vaultSettingsKeyFor } from '../services/vaultSettings'
import { logRuntimeError } from '../services/logger'
import { focusFirstInvalidField } from './useFieldError'
import { publishAppNotice, reportUiPromiseFailure } from '../app/appNoticeStore'
import { linkWithMapping, type TrackerMirrorMapping } from '../app/trackerMirrorMappingModel'
import { cx } from '../app/uiText'
import { trackerCredentialNotDeletedNotice } from '../domain/appNotices'
import { trackerLabel } from '../domain/trackerMirror/mirrorConflicts'
import { trackerConnectionId, trackerMirrorRecordsRelativePath } from '../domain/trackerMirror/mirrorLinks'
import type { MirrorLink, MirrorRunSummary, TrackerKind } from '../domain/trackerMirror/mirrorTypes'
import { confirmDestructiveAction } from '../platform/confirmDestructive'
import { platformApi, corePlatformApi, platformMethod } from '../platform/platformApi'
import { requestGitFlush } from '../services/rendererVaultFlush'
import { useReadModelView } from '../app/readModel/hooks'
import type { ReadModelView } from '../services/readModel/client/types'
import { viewListRows } from '../services/readModel/client/typedReads'
import { availableTrackerKinds, loadTrackerConnector } from '../services/trackerMirror/connectorRegistry'
import {
  createFileMirrorStateStore,
  loadMirrorLinks,
  parseMirrorRunLog,
  platformVaultTextFiles,
  updateMirrorLinks,
  trackerMirrorRunLogRelativePath,
} from '../services/trackerMirror/trackerMirrorFiles'
import type { TrackerMirrorDeviceState } from '../services/trackerMirror/trackerMirrorService'
import { relayTrackerTransport } from '../services/trackerMirror/trackerRelayTransport'
import type { TrackerAuthType } from '../services/trackerMirror/trackerRelayTypes'
import { Pill, SelectInput, StatusLine } from './FormAtoms'
import { TextButton } from './TextButton'
import { TrackerMirrorMappingForm } from './TrackerMirrorMappingForm'
import { TrackerMirrorPeopleMapping } from './TrackerMirrorPeopleMapping'
import { errorMessage } from '../domain/errors'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { nowDate } from '../domain/dateKeys'

type ProjectOption = { id: string; name: string }

export type TrackerMirrorSettingsProps = {
  vaultPath: string
}

const visibleRuns = 10

/** The vault's active projects (read model; empty until the answer arrives). */
function loadProjects(view: ReadModelView): ProjectOption[] {
  const result = viewListRows(view, { kind: 'project', filters: { archive: 'active' }, page: { limit: 500, offset: 0 } })
  return (result?.rows ?? []).map((row) => {
    const record = row as unknown as { id: string; name?: unknown; title?: unknown }
    const name = typeof record.name === 'string' && record.name ? record.name : typeof record.title === 'string' && record.title ? record.title : record.id
    return { id: record.id, name }
  })
}

function authFor(tracker: TrackerKind, username: string): { authType: TrackerAuthType; username?: string } {
  // Jira Cloud signs in with account email + API token (basic); Jira Data
  // Center personal access tokens, Asana, GitLab (api scope) and the mock tracker use bearer.
  return tracker === 'jira' && username ? { authType: 'basic', username } : { authType: 'bearer' }
}

/** After a link is gone: this device's token for its site goes too, unless another link still uses
 *  the same connection. A failed delete is shown to the user, never swallowed (SEC-1). */
async function deleteCredentialOfRemovedLink(remaining: MirrorLink[], removed: MirrorLink) {
  const id = trackerConnectionId(removed)
  if (remaining.some((candidate) => trackerConnectionId(candidate) === id)) return
  try {
    const api = platformApi()
    if (!api?.deleteTrackerCredential) throw new Error('Tracker tokens can only be removed in the desktop app.')
    await api.deleteTrackerCredential(id)
  } catch (error) {
    logRuntimeError('tracker_mirror.credential_delete_failed', error)
    publishAppNotice(trackerCredentialNotDeletedNotice(removed.siteUrl))
  }
}

async function saveCredential(link: MirrorLink, username: string, token: string) {
  const api = platformApi()
  if (!api?.setTrackerCredential) throw new Error('Tracker tokens can only be saved in the desktop app.')
  await api.setTrackerCredential(trackerConnectionId(link), { siteUrl: link.siteUrl, ...authFor(link.tracker, username.trim()), token: token.trim() })
}

function TokenForm({ link, onSaved }: { link: MirrorLink; onSaved: () => void }) {
  const [username, setUsername] = useState('')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null)
  const save = async () => {
    setBusy(true)
    try {
      await saveCredential(link, username, token)
      setToken('')
      setMessage({ error: false, text: 'Token saved on this device.' })
      onSaved()
    } catch (error) {
      setMessage({ error: true, text: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="settings-api-key-controls">
        {link.tracker === 'jira' ? (
          <input aria-label="Account email" className="settings-text-input" type="text" autoComplete="off" placeholder="Account email" value={username} onChange={(event) => setUsername(event.currentTarget.value)} />
        ) : null}
        <input aria-label="Access token" className="settings-text-input" type="password" autoComplete="off" placeholder={trackerProjectFieldHint(link.tracker).token.replace(' (stored only on this device)', ' for this device')} value={token} onChange={(event) => setToken(event.currentTarget.value)} />
        <TextButton disabled={busy || !token.trim()} onClick={() => void save()}>Save Token</TextButton>
      </div>
      {message ? <StatusLine error={message.error} role={message.error ? 'alert' : 'status'}>{message.text}</StatusLine> : null}
    </>
  )
}

function TrackerMirrorRow({ link, row: rowInput, vaultPath, onSyncNow, onChanged, onToggle, onUnlink, onSaveMapping }: {
  link: MirrorLink
  vaultPath: string
  row: Omit<Parameters<typeof trackerMirrorRowModel>[0], 'tokenSaved'>
  onSyncNow: () => Promise<MirrorRunSummary[]>
  onChanged: () => void
  onToggle: () => Promise<void>
  onUnlink: () => Promise<void>
  onSaveMapping: (mapping: TrackerMirrorMapping) => Promise<void>
}) {
  const [busy, setBusy] = useState('')
  const [mapping, setMapping] = useState(false)
  const [peopleOpen, setPeopleOpen] = useState(false)
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null)
  const [tokenSaved, setTokenSaved] = useState<boolean | null>(null)
  const model = trackerMirrorRowModel({ ...rowInput, tokenSaved })
  const peopleMapping = trackerNeedsPeopleMapping(link.tracker) && model.runsHere

  useEffect(() => {
    const api = platformApi()
    if (!api?.trackerCredentialStatus) return undefined
    let cancelled = false
    const pending = api.trackerCredentialStatus(trackerConnectionId(link))
    void (async () => {
      try {
        const status = await pending
        if (!cancelled) setTokenSaved(status.saved)
      } catch (error) {
        reportUiPromiseFailure(error)
      }
    })()
    return () => { cancelled = true }
  }, [link])

  const act = async (label: string, action: () => Promise<void>) => {
    setBusy(label)
    setMessage(null)
    try {
      await action()
    } catch (error) {
      setMessage({ error: true, text: errorMessage(error) })
    } finally {
      setBusy('')
    }
  }

  return (
    <li className="mlx-model-row" aria-label={model.title}>
      <div className="mlx-model-info">
        <strong className="mlx-model-name">{model.title}</strong>
        <span className="on-device-model-pills">
          {model.pills.map((pill, index) => (
            <Pill key={pill} className={cx('on-device-model-pill', index === 0 && model.tone === 'error' && 'is-error')}>{pill}</Pill>
          ))}
        </span>
        <small className="mlx-model-id">{model.meta}</small>
        {model.error ? <StatusLine error>{model.error}</StatusLine> : null}
        {model.itemErrors.slice(0, 3).map((line) => <StatusLine key={line} error>{line}</StatusLine>)}
        {tokenSaved === false ? (
          <>
            <small className="settings-muted">No token for {trackerLabel(link.tracker)} is saved on this device yet.</small>
            <TokenForm link={link} onSaved={() => setTokenSaved(true)} />
          </>
        ) : null}
        {message ? <StatusLine error={message.error} role={message.error ? 'alert' : 'status'}>{message.text}</StatusLine> : null}
        {mapping ? <TrackerMirrorMappingForm link={link} onSave={onSaveMapping} /> : null}
        {peopleMapping && peopleOpen ? <TrackerMirrorPeopleMapping link={link} vaultPath={vaultPath} /> : null}
      </div>
      <div className="mlx-model-actions">
        {model.canSyncNow ? (
          <TextButton icon={<RefreshActionIcon size={14} aria-hidden="true" />} disabled={busy !== ''} onClick={() => void act('sync', async () => {
            const [summary] = await onSyncNow()
            if (summary?.error) setMessage({ error: true, text: summary.error })
            onChanged()
          })}>
            {busy === 'sync' ? 'Syncing…' : 'Sync Now'}
          </TextButton>
        ) : null}
        <TextButton variant="subtle" icon={<SlidersHorizontal size={14} aria-hidden="true" />} aria-expanded={mapping} onClick={() => setMapping((open) => !open)}>
          Mapping
        </TextButton>
        {peopleMapping ? (
          <TextButton variant="subtle" icon={<Users size={14} aria-hidden="true" />} aria-expanded={peopleOpen} onClick={() => setPeopleOpen((open) => !open)}>
            People
          </TextButton>
        ) : null}
        <TextButton variant="subtle" icon={link.enabled ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />} disabled={busy !== ''} onClick={() => void act('toggle', onToggle)}>
          {link.enabled ? 'Pause' : 'Resume'}
        </TextButton>
        <TextButton variant="danger" icon={<Unlink size={14} aria-hidden="true" />} disabled={busy !== ''} onClick={() => void act('unlink', onUnlink)}>
          Unlink
        </TextButton>
      </div>
    </li>
  )
}

function AddLinkForm({ trackers, defaultTracker, projects, remoteDraft, onCancel, onAdd }: {
  trackers: TrackerKind[]
  defaultTracker: TrackerKind
  projects: ProjectOption[]
  /** The vault's own git remote as a GitLab project, the new link's starting point (decision 8). */
  remoteDraft: Pick<TrackerLinkDraft, 'tracker' | 'projectKey'> | null
  onCancel: () => void
  onAdd: (link: MirrorLink, credentials: { username: string; token: string }) => Promise<void>
}) {
  const fromRemote = remoteDraft && trackers.includes(remoteDraft.tracker) ? remoteDraft : null
  const [draft, setDraft] = useState<TrackerLinkDraft>({ tracker: fromRemote?.tracker ?? defaultTracker, siteUrl: '', projectKey: fromRemote?.projectKey ?? '', jql: '', filter: '', poutineProjectId: '' })
  const hint = trackerProjectFieldHint(draft.tracker)
  const [username, setUsername] = useState('')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ text: string; field?: TrackerLinkDraftField }>({ text: '' })
  const errorId = `${useId()}-error`
  const formRef = useRef<HTMLDivElement | null>(null)
  // A11-14: a submit-time error moves focus to its field, which names the message (aria-describedby).
  useEffect(() => { if (error.field) focusFirstInvalidField(formRef.current) }, [error])
  const fieldError = (field: TrackerLinkDraftField) => (error.field === field ? { 'aria-invalid': true as const, 'aria-describedby': errorId } : {})
  const set = (patch: Partial<TrackerLinkDraft>) => setDraft((current) => ({ ...current, ...patch }))

  const submit = async () => {
    const result = trackerLinkFromDraft(draft, { now: nowDate() })
    if (!result.ok) {
      setError({ text: result.error, field: result.field })
      return
    }
    setBusy(true)
    setError({ text: '' })
    try {
      await onAdd(result.link, { username, token })
    } catch (caught) {
      setError({ text: errorMessage(caught) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settings-inline-section" aria-label="New tracker link" ref={formRef}>
      <div className="settings-api-key-controls">
        <SelectInput label="Tracker" value={draft.tracker} onChange={(value) => set({ tracker: value as TrackerKind })}>
          {trackers.map((tracker) => <option key={tracker} value={tracker}>{trackerLabel(tracker)}</option>)}
        </SelectInput>
        <input {...fieldError('siteUrl')} aria-label="Tracker address" className="settings-text-input" type="url" autoComplete="off" placeholder={hint.address} value={draft.siteUrl} onChange={(event) => set({ siteUrl: event.currentTarget.value })} />
      </div>
      <div className="settings-api-key-controls">
        <input {...fieldError('projectKey')} aria-label="Tracker project" className="settings-text-input" type="text" autoComplete="off" placeholder={hint.project} value={draft.projectKey} onChange={(event) => set({ projectKey: event.currentTarget.value })} />
        {draft.tracker === 'jira' ? (
          <input aria-label="JQL filter" className="settings-text-input" type="text" autoComplete="off" placeholder="Optional JQL filter" value={draft.jql} onChange={(event) => set({ jql: event.currentTarget.value })} />
        ) : null}
        {draft.tracker === 'gitlab' ? (
          <input {...fieldError('filter')} aria-label="Issue filter" className="settings-text-input" type="text" autoComplete="off" placeholder="Filter, e.g. labels=team" value={draft.filter ?? ''} onChange={(event) => set({ filter: event.currentTarget.value })} />
        ) : null}
      </div>
      <div className="settings-api-key-controls">
        <SelectInput label="Poutine project" invalid={error.field === 'poutineProjectId'} aria-describedby={error.field === 'poutineProjectId' ? errorId : undefined} value={draft.poutineProjectId} onChange={(value) => set({ poutineProjectId: value })}>
          <option value="">Choose a Poutine project…</option>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </SelectInput>
      </div>
      <div className="settings-api-key-controls">
          {draft.tracker === 'jira' ? (
            <input aria-label="Account email" className="settings-text-input" type="text" autoComplete="off" placeholder="Account email" value={username} onChange={(event) => setUsername(event.currentTarget.value)} />
          ) : null}
          <input aria-label="Access token" className="settings-text-input" type="password" autoComplete="off" placeholder={hint.token} value={token} onChange={(event) => setToken(event.currentTarget.value)} />
        </div>
      <small className="settings-muted">Each person saves their own token on their own device; their device then mirrors this link with it. The account email is for Jira Cloud; leave it empty for a Data Center token.</small>
      {error.text ? <StatusLine error id={errorId} role="alert">{error.text}</StatusLine> : null}
      <div className="settings-api-key-controls">
        <TextButton icon={<Link2 size={14} aria-hidden="true" />} disabled={busy} onClick={() => void submit()}>{busy ? 'Checking…' : 'Save link'}</TextButton>
        <TextButton variant="subtle" disabled={busy} onClick={onCancel}>Cancel</TextButton>
      </div>
    </div>
  )
}

/**
 * Settings → Tracker mirror (PHASES-1-9-PLAN.md J1; ownership in
 * docs/ui-component-strategy.md "Tracker Mirror (Jira / Asana / GitLab) Settings"):
 * the vault's links (Poutine project ↔ tracker project), each with its status (last run, counts, errors, conflicts), "Sync Now", this
 * device's token, and the recent run log. Lazy-loaded; desktop only.
 */
export default function TrackerMirrorSettings({ vaultPath }: TrackerMirrorSettingsProps) {
  const files = useMemo(() => platformVaultTextFiles(vaultPath), [vaultPath])
  const [links, setLinks] = useState<MirrorLink[] | null>(null)
  const [state, setState] = useState<Record<string, TrackerMirrorDeviceState>>({})
  const [runs, setRuns] = useState<MirrorRunSummary[]>([])
  const [remoteDraft, setRemoteDraft] = useState<Pick<TrackerLinkDraft, 'tracker' | 'projectKey'> | null>(null)
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')
  const readModel = useReadModelView()
  const projects = useMemo(() => loadProjects(readModel), [readModel])
  const trackers = useMemo(() => availableTrackerKinds(), [])
  const [defaultTracker] = trackers

  const reload = useCallback(async () => {
    try {
      const [nextLinks, nextState, runLog] = await Promise.all([
        loadMirrorLinks(files),
        createFileMirrorStateStore(files).load(),
        files.read(trackerMirrorRunLogRelativePath),
      ])
      setLinks(nextLinks)
      setState(nextState)
      setRuns(parseMirrorRunLog(runLog, visibleRuns))
      setError('')
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }, [files])

  useEffect(() => {
    let cancelled = false
    void reload()
    void (async () => {
      try {
        // Decision 8: a new link starts from the vault's own git remote.
        const settings = await loadVaultSettings(vaultPath).catch((error: unknown) => { logRuntimeError('settings.tracker_mirror_vault_read_failed', error); return {} })
        const config = await loadRemoteSyncConfig(vaultSettingsKeyFor(settings, vaultPath))
        if (!cancelled) setRemoteDraft(trackerLinkDraftFromRemote(config?.remoteUrl))
      } catch (error) {
        reportUiPromiseFailure(error)
      }
    })()
    const unsubscribe = subscribeTrackerMirrorRuns((detail) => {
      if (detail.root === vaultPath) void reload()
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [reload, vaultPath])

  const writeLinks = async (update: (current: MirrorLink[]) => MirrorLink[]) => {
    // Over the file as it is now: a link another device added since we loaded is kept.
    await updateMirrorLinks(files, update)
    await reload()
  }

  const addLink = async (link: MirrorLink, credentials: { username: string; token: string }) => {
    // One link per tracker project in a vault (a second would adopt the first one's tasks).
    const refuseShared = async (candidate: MirrorLink) => {
      const shared = trackerLinkScopeError(await loadMirrorLinks(files), candidate)
      if (shared) throw new Error(shared)
    }
    await refuseShared(link)
    let checked = link
    {
      if (credentials.token.trim()) await saveCredential(link, credentials.username, credentials.token)
      else if (!(await platformMethod('trackerCredentialStatus')?.(trackerConnectionId(link)))?.saved) throw new Error('Enter an access token for this device.')
      const transport = relayTrackerTransport(trackerConnectionId(link))
      const connector = transport ? await loadTrackerConnector(link.tracker, transport) : null
      if (!connector) throw new Error(`${trackerLabel(link.tracker)} is not available on this device.`)
      // SEC-1: main's relay sends only to a site the vault's COMMITTED links name
      // (electron/committedTrackerLinks.ts), so the link is stored and committed first, checked
      // against the tracker next, and taken out again when the tracker refuses it.
      await writeLinks((current) => [...current, link])
      try {
        const committed = await requestGitFlush(vaultPath)
        if (committed?.ok !== true) throw new Error(committed?.reason?.trim() || 'The new link was not committed, so it could not be checked. Nothing was linked.')
        const described = await connector.describeProject(link)
        checked = {
          ...link,
          ...(described.flavor ? { flavor: described.flavor } : {}),
          external: { ...link.external, ...(described.projectKey ? { projectKey: described.projectKey } : {}), projectName: described.projectName },
          ...(described.options ? { options: { ...link.options, ...described.options } } : {}),
        }
        // The tracker's own key (GitLab: the numeric id for a typed path) may name a linked project.
        await refuseShared(checked)
      } catch (error) {
        await writeLinks((current) => current.filter((candidate) => candidate.id !== link.id))
        await deleteCredentialOfRemovedLink(await loadMirrorLinks(files), link)
        throw error
      }
      await writeLinks((current) => current.map((candidate) => (candidate.id === link.id ? checked : candidate)))
    }
    setAdding(false)
    void (async () => {
      try {
        await syncTrackerMirrorNow(vaultPath, checked.id)
        return await reload()
      } catch (error) {
        reportUiPromiseFailure(error)
      }
    })()
  }

  const unlink = async (link: MirrorLink) => {
    const confirmed = await confirmDestructiveAction({
      title: 'Unlink tracker project',
      message: 'Mirroring stops. The Poutine tasks and the tracker items both stay as they are.',
      confirmTitle: 'Unlink',
    })
    if (!confirmed) return
    await writeLinks((current) => current.filter((candidate) => candidate.id !== link.id))
    await deleteCredentialOfRemovedLink(await loadMirrorLinks(files), link)
    await corePlatformApi()?.deleteFile(joinVaultPath(vaultPath, trackerMirrorRecordsRelativePath(link.id))).catch(reportUiPromiseFailure)
  }

  const projectName = (id: string) => projects.find((project) => project.id === id)?.name
  const linkTitle = (linkId: string) => links?.find((link) => link.id === linkId)

  return (
    <section className="settings-section" aria-label="Tracker mirror">
      <div>
        <h2>Tracker mirror</h2>
        <p>
          Mirror the tasks of a Poutine project with a Jira, Asana or GitLab project, both ways. Changes to different fields
          merge; the same field changed on both sides goes to the sync conflict inbox. Deleting on one side archives
          on the other. Every member's device that has their own token mirrors the link, every 5 minutes while Poutine is open, and writes the changes made on it with that token.
        </p>
      </div>
      {error ? <StatusLine error>{error}</StatusLine> : null}
      {links && links.length > 0 ? (
        <ol className="mlx-model-list" aria-label="Tracker links">
          {links.map((link) => (
            <TrackerMirrorRow
              key={link.id}
              link={link}
              vaultPath={vaultPath}
              row={{ link, ...(state[link.id] ? { state: state[link.id] } : {}), ...(projectName(link.poutineProjectId) ? { projectName: projectName(link.poutineProjectId) } : {}) }}
              onSyncNow={() => syncTrackerMirrorNow(vaultPath, link.id)}
              onChanged={() => void reload()}
              onToggle={() => writeLinks((current) => current.map((candidate) => (candidate.id === link.id ? { ...candidate, enabled: !candidate.enabled } : candidate)))}
              onUnlink={() => unlink(link)}
              onSaveMapping={(mapping) => writeLinks((current) => current.map((candidate) => (candidate.id === link.id ? linkWithMapping(candidate, mapping) : candidate)))}
            />
          ))}
        </ol>
      ) : null}
      {links && links.length === 0 ? <small className="settings-muted">No tracker projects are linked to this vault.</small> : null}
      {defaultTracker === undefined ? (
        <small className="settings-muted">No tracker connectors are available in this build yet.</small>
      ) : adding ? (
        <AddLinkForm trackers={trackers} defaultTracker={defaultTracker} projects={projects} remoteDraft={remoteDraft} onCancel={() => setAdding(false)} onAdd={addLink} />
      ) : (
        <div className="settings-api-key-controls">
          <TextButton icon={<Link2 size={14} aria-hidden="true" />} onClick={() => setAdding(true)}>Add Link</TextButton>
        </div>
      )}
      {runs.length > 0 ? (
        <>
          <small className="mlx-model-id">Recent runs on this device</small>
          <ul className="agent-run-lines" aria-label="Recent mirror runs">
            {runs.map((run) => {
              const link = linkTitle(run.linkId)
              return <li key={`${run.linkId}:${run.startedAt}`}>{link ? `${link.external.projectKey}: ` : ''}{trackerMirrorRunLine(run)}</li>
            })}
          </ul>
        </>
      ) : null}
    </section>
  )
}
