import { CheckboxInput, StatusLine } from './FormAtoms'
import { useEffect, useId, useState } from 'react'
import { useDeviceClass } from '../app/deviceClassContext'
import { Cloud, FolderDown, Unplug } from 'lucide-react'
import { RefreshActionIcon } from './ActionIcons'
import { TextButton } from './TextButton'
import {
  clearRemoteSyncConfig,
  hasRemoteSyncToken,
  loadRemoteSyncConfig,
  remoteSyncAvailable,
  remoteSyncHistoryNotice,
  remoteSyncOpenSharedHint,
  remoteSyncPrivacyNotice,
  remoteSyncTokenScopeHint,
  remoteSyncUsernameHint,
  saveRemoteSyncConfig,
  setRemoteSyncToken,
} from '../services/remoteSyncConfig'
import { loadVaultSettings, vaultSettingsKeyFor } from '../services/vaultSettings'
import { logRuntimeError } from '../services/logger'
import { applyRemoteSyncConfigToHelper, awaitRemoteSyncStatus, remoteSyncTokenFields, sendRemoteSyncCommand } from '../app/remoteSyncAdapter'
import { confirmDestructiveAction } from '../platform/confirmDestructive'
import { subscribeLanSyncEvents } from '../app/lanSyncAdapter'
import { syncStatusSummary, useVaultSyncStatus } from '../app/syncStatusStore'
import { errorMessageOr } from '../domain/errors'
import { platformMethod } from '../platform/platformApi'
import { requestAppCommand } from '../platform/appCommandRequests'
import { markVaultShared, sharedVaultChatsNotice } from '../app/sharedVaultChats'
import { nowDate } from '../domain/dateKeys'

type RemoteSyncStatusLine = { message: string; error: boolean; at?: string }
type RemoteSyncAction = 'connect' | 'sync' | 'disconnect' | 'erase' | 'openShared'

/** What the panel's erase callback reports. `previewOnly` does not push. */
export type RemoteHistoryEraseResult = { ok: boolean; message?: string; rewrittenCommits?: number }

const verifyTimeoutMs = 30_000
const syncTimeoutMs = 180_000
const helperUnreachable = 'Unable to reach the sync helper.'
const syncTimedOut = 'The remote did not answer within 3 minutes. The next sync round tries again; its result shows here.'
/** CW7: the same words as the helper's reply to an empty config (HelperProtocol.swift). */
const remoteSyncDisconnected = 'Remote Sync disconnected. The repository was left unchanged.'
const failurePrefix: Record<RemoteSyncAction | 'load', string> = {
  load: 'Unable to read this vault’s Remote Sync settings',
  connect: 'Unable to link Remote Sync',
  sync: 'Unable to sync with the remote',
  disconnect: 'Unable to disconnect Remote Sync',
  erase: 'Unable to erase the note from remote history',
  openShared: 'Unable to open the shared vault',
}

function remoteSyncFailureLine(action: RemoteSyncAction | 'load', error: unknown): RemoteSyncStatusLine {
  return { message: `${failurePrefix[action]}: ${errorMessageOr(error, 'unknown error')}`, error: true }
}

/**
 * "Remote Sync" section of the Sync panel (Mac): configure a git remote —
 * a private GitHub, GitLab or Gitea repository, or a bare repo path — to sync and back up
 * this vault. The URL is device-local app settings; the token lives in secure
 * storage (apiKeys pattern) and is never written to the vault. The Connect
 * flow verifies the remote's vault identity (one remote ↔ one vault) before
 * saving. Remote sync rounds surface in the same event history as LAN syncs.
 */
export function RemoteSyncSettings({ vaultPath, onEraseNoteFromRemoteHistory }: {
  vaultPath: string
  /** When set, and Remote Sync is connected, the section can erase one note from this device's history. */
  onEraseNoteFromRemoteHistory?: (objectPath: string, previewOnly: boolean) => Promise<RemoteHistoryEraseResult>
}) {
  const available = remoteSyncAvailable()
  const localRepoExample = useDeviceClass() === 'windows' ? 'D:\\Drive\\vault.git' : '/Volumes/Drive/vault.git'
  const bareRepoHost = useDeviceClass() === 'windows' ? 'another computer or a NAS' : 'a Mac/NAS'
  // The settings key of the vault this panel shows; '' until it has loaded for this vaultPath, so
  // no action can save a config under an empty key or the previous vault's key (J5-1).
  const [loadedKey, setLoadedKey] = useState({ vaultPath: '', key: '' })
  const vaultKey = loadedKey.vaultPath === vaultPath ? loadedKey.key : ''
  const [urlDraft, setUrlDraft] = useState('')
  const [usernameDraft, setUsernameDraft] = useState('')
  const [tokenDraft, setTokenDraft] = useState('')
  const [notePathDraft, setNotePathDraft] = useState('')
  const [tokenSaved, setTokenSaved] = useState(false)
  const tokenHintId = useId()
  const usernameHintId = useId()
  const [configured, setConfigured] = useState(false)
  // Other people can push to this vault's remote: chats stay on the device that started them (sharedVault in settings).
  const [sharedMarked, setSharedMarked] = useState(false)
  const [sharedDraft, setSharedDraft] = useState(false)
  const [busy, setBusy] = useState<'' | RemoteSyncAction>('')
  const [status, setStatus] = useState<RemoteSyncStatusLine | null>(null)
  // Device-local persisted remote status (last success / open error), shown
  // until a live round reports — survives remounts and restarts.
  const persisted = useVaultSyncStatus(vaultPath).remote

  useEffect(() => {
    if (!available || !vaultPath) return
    let cancelled = false
    void (async () => {
      const settings = await loadVaultSettings(vaultPath).catch((error: unknown) => { logRuntimeError('settings.remote_sync_vault_read_failed', error); return {} })
      const key = vaultSettingsKeyFor(settings, vaultPath)
      try {
        const config = await loadRemoteSyncConfig(key)
        const tokenStored = await hasRemoteSyncToken(key)
        if (cancelled) return
        setConfigured(Boolean(config))
        setUrlDraft(config?.remoteUrl ?? '')
        setUsernameDraft(config?.username ?? '')
        setTokenSaved(tokenStored)
        setSharedMarked((settings as { sharedVault?: boolean }).sharedVault === true)
      } catch (error) {
        if (!cancelled) setStatus(remoteSyncFailureLine('load', error))
      }
      if (!cancelled) setLoadedKey({ vaultPath, key })
    })()
    return () => { cancelled = true }
  }, [available, vaultPath])

  // Background/periodic rounds report through the shared event stream; keep the
  // status line current even for syncs this panel didn't start.
  useEffect(() => {
    if (!available) return
    return subscribeLanSyncEvents((event) => {
      if (event.kind !== 'remote_sync_status' || !event.message) return
      // The helper's "Remote Sync configured." acknowledges a config this panel just sent; it never replaces "Connected.".
      if (event.errorCode === 'configured') return
      setStatus({ message: event.message, error: event.status === 'error', at: nowDate().toLocaleTimeString() })
    })
  }, [available])

  if (!available) return null

  /** Runs one button's action; a thrown IPC or keychain error ends it with an error line, never a stuck one. */
  const run = async (action: RemoteSyncAction, body: () => Promise<boolean>): Promise<boolean> => {
    setBusy(action)
    try {
      return await body()
    } catch (error) {
      setStatus(remoteSyncFailureLine(action, error))
      return false
    } finally {
      setBusy('')
    }
  }

  const verifyAndSave = async (remoteUrl: string): Promise<boolean> => {
    setStatus({ message: 'Checking the remote…', error: false })
    // A typed token is sent as-is; otherwise main fills in the stored one.
    const tokenSource = { typedToken: tokenDraft.trim(), vaultKey }
    const verify = await sendRemoteSyncCommand({
      command: 'remote_sync_verify',
      remoteUrl,
      ...(usernameDraft.trim() ? { remoteUsername: usernameDraft.trim() } : {}),
      ...remoteSyncTokenFields(tokenSource),
    })
    if (!verify.ok || !verify.commandId) {
      setStatus({ message: verify.reason ?? helperUnreachable, error: true })
      return false
    }
    const reply = await awaitRemoteSyncStatus(verify.commandId, verifyTimeoutMs)
    if (!reply) {
      setStatus({ message: 'The remote did not answer in time.', error: true })
      return false
    }
    const accepted = reply.errorCode === 'empty' || reply.errorCode === 'matched'
    if (!accepted) {
      setStatus({ message: reply.message ?? 'The remote refused the connection.', error: true })
      return false
    }
    const config = { remoteUrl, ...(usernameDraft.trim() ? { username: usernameDraft.trim() } : {}) }
    await saveRemoteSyncConfig(vaultKey, config)
    if (tokenDraft.trim()) {
      await setRemoteSyncToken(vaultKey, tokenDraft.trim(), remoteUrl)
      setTokenSaved(true)
      setTokenDraft('')
    }
    await applyRemoteSyncConfigToHelper(config, tokenSource)
    setConfigured(true)
    setStatus({ message: `Connected. ${reply.message ?? ''}`.trim(), error: false })
    return true
  }

  const syncNow = (startMessage = 'Syncing with the remote…') => run('sync', async () => {
    setStatus({ message: startMessage, error: false })
    // The vault's remote goes to the helper first: right after the vault opens, its boot-time
    // config (useRemoteSyncBoot) may not have reached the helper yet, and the round would answer
    // "No remote is configured" (found by the GitLab multi-user test). Applying it again is idempotent.
    const config = vaultKey ? await loadRemoteSyncConfig(vaultKey) : null
    if (config) await applyRemoteSyncConfigToHelper(config, { vaultKey })
    const result = await sendRemoteSyncCommand({ command: 'remote_sync_now' })
    if (!result.ok || !result.commandId) {
      setStatus({ message: result.reason ?? helperUnreachable, error: true })
      return false
    }
    // The terminal remote_sync_status also lands via the subscription above;
    // awaiting here bounds the button's busy state and reports a round that never answers.
    const reply = await awaitRemoteSyncStatus(result.commandId, syncTimeoutMs)
    if (!reply) setStatus({ message: syncTimedOut, error: true })
    return Boolean(reply)
  })

  const connect = async () => {
    const remoteUrl = urlDraft.trim()
    if (!remoteUrl) {
      setStatus({ message: 'Enter a remote URL: an HTTPS repository URL or a bare repo path.', error: true })
      return
    }
    if (!vaultKey) return
    const connected = await run('connect', async () => {
      if (sharedDraft && !sharedMarked) {
        const marked = await markVaultShared(vaultPath)
        if (!marked.marked) {
          setStatus({ message: marked.message, error: true })
          return false
        }
        setSharedMarked(true)
      }
      return verifyAndSave(remoteUrl)
    })
    if (connected) await syncNow('Connected. Syncing with the remote…')
  }

  // Open shared vault (docs/shared-vaults-design.md): clone the remote's main into a new folder,
  // keep its remote config and the typed token under the cloned vault's id, and open it.
  const openShared = () => run('openShared', async () => {
    const remoteUrl = urlDraft.trim()
    const openSharedVault = platformMethod('openSharedVault')
    if (!remoteUrl || !openSharedVault) return false
    setStatus({ message: 'Downloading the shared vault…', error: false })
    const opened = await openSharedVault({ remoteUrl, username: usernameDraft.trim(), token: tokenDraft.trim() })
    if (!opened.ok) {
      setStatus({ message: 'Nothing was opened.', error: false })
      return false
    }
    const config = { remoteUrl, ...(usernameDraft.trim() ? { username: usernameDraft.trim() } : {}) }
    await saveRemoteSyncConfig(opened.vaultId, config)
    if (tokenDraft.trim()) await setRemoteSyncToken(opened.vaultId, tokenDraft.trim(), remoteUrl)
    setTokenDraft('')
    setStatus({ message: `Opened the shared vault in ${opened.path}.`, error: false })
    requestAppCommand({ id: 'file.openVaultPath', path: opened.path })
    return true
  })

  const eraseNote = () => run('erase', async () => {
    const erase = onEraseNoteFromRemoteHistory
    const objectPath = notePathDraft.trim()
    if (!erase || !objectPath) return false
    setStatus({ message: 'Checking which commits would change…', error: false })
    const preview = await erase(objectPath, true)
    if (!preview.ok) {
      setStatus({ message: preview.message ?? 'Unable to preview the history erase.', error: true })
      return false
    }
    const count = preview.rewrittenCommits ?? 0
    if (count === 0) {
      setStatus({ message: preview.message ?? 'That note is not in the vault’s history. Nothing was pushed.', error: false })
      return false
    }
    const confirmed = await confirmDestructiveAction({
      title: 'Erase a note from remote history',
      message: `${count} commits would change. This rewrites the vault’s history and force-pushes it, which works only when the remote’s main branch is not protected. Every other copy of the vault erases the note too when it next syncs. A pack of the old history stays in restore leftovers. This cannot be undone from the remote.`,
      confirmTitle: 'Erase',
      cancelTitle: 'Cancel',
    })
    if (!confirmed) {
      setStatus({ message: 'Nothing was pushed.', error: false })
      return false
    }
    setStatus({ message: 'Erasing the note from this device’s history…', error: false })
    const done = await erase(objectPath, false)
    setStatus({ message: done.message ?? (done.ok ? 'Erased the note from this device’s history.' : 'The erase failed.'), error: !done.ok })
    return done.ok
  })

  const disconnect = () => run('disconnect', async () => {
    await clearRemoteSyncConfig(vaultKey)
    await applyRemoteSyncConfigToHelper(null, null)
    setConfigured(false)
    setTokenSaved(false)
    setStatus({ message: remoteSyncDisconnected, error: false })
    return true
  })

  const actionsDisabled = busy !== '' || !vaultKey

  return (
    <section className="settings-section settings-inline-section remote-sync-section">
      <h3>Remote Sync</h3>
      <small className="settings-muted">
        Share, back up and sync this vault through a git remote — a private GitHub, GitLab or Gitea repository, or a bare repo on {bareRepoHost}.
        The token is stored only on this device. SSH remotes are not supported yet. The URL can also be a local path, such as {localRepoExample}, which needs no token.
      </small>
      <small className="settings-muted">{remoteSyncPrivacyNotice}</small>
      <small className="settings-muted">{remoteSyncHistoryNotice}</small>
      <div className="settings-api-key-controls">
        <input
          aria-label="Remote repository URL"
          className="settings-text-input"
          type="text"
          autoComplete="off"
          placeholder="https://github.com/you/vault.git"
          value={urlDraft}
          onChange={(event) => setUrlDraft(event.currentTarget.value)}
        />
      </div>
      <div className="settings-api-key-controls">
        <input
          aria-label="Remote username"
          aria-describedby={usernameHintId}
          className="settings-text-input"
          type="text"
          autoComplete="off"
          placeholder="Username"
          value={usernameDraft}
          onChange={(event) => setUsernameDraft(event.currentTarget.value)}
        />
      </div>
      <small id={usernameHintId} className="settings-muted">{remoteSyncUsernameHint}</small>
      {platformMethod('vaultHistoryHasChats') ? (
        <CheckboxInput
          label="Other people can use this repository"
          checked={sharedMarked || sharedDraft}
          disabled={sharedMarked || busy !== ''}
          onChange={setSharedDraft}
        >
          Other people can use this repository
        </CheckboxInput>
      ) : null}
      {sharedMarked ? <small className="settings-muted">{sharedVaultChatsNotice}</small> : null}
      <div className="settings-api-key-controls">
        <input
          aria-label="Remote access token"
          aria-describedby={tokenHintId}
          className="settings-text-input"
          type="password"
          autoComplete="off"
          placeholder={tokenSaved ? 'Replace saved token' : 'Access token'}
          value={tokenDraft}
          onChange={(event) => setTokenDraft(event.currentTarget.value)}
        />
        <TextButton
          icon={<Cloud size={14} />}
          disabled={actionsDisabled || !urlDraft.trim()}
          onClick={() => void connect()}
        >
          {configured ? 'Reconnect' : 'Connect'}
        </TextButton>
        {!configured && platformMethod('openSharedVault') ? (
          <TextButton icon={<FolderDown size={14} />} disabled={busy !== '' || !urlDraft.trim()} onClick={() => void openShared()}>
            Open shared vault
          </TextButton>
        ) : null}
        {configured ? (
          <>
            <TextButton icon={<RefreshActionIcon size={14} />} disabled={actionsDisabled} onClick={() => void syncNow()}>
              Sync Now
            </TextButton>
            <TextButton variant="danger" icon={<Unplug size={14} />} disabled={actionsDisabled} onClick={() => void disconnect()}>
              Disconnect
            </TextButton>
          </>
        ) : null}
      </div>
      <small id={tokenHintId} className="settings-muted">{remoteSyncTokenScopeHint}</small>
      {!configured ? (
        <small className="settings-muted">{remoteSyncOpenSharedHint}</small>
      ) : null}
      {onEraseNoteFromRemoteHistory && configured ? (
        <div className="settings-api-key-controls">
          <input
            aria-label="Note to erase from remote history"
            className="settings-text-input"
            type="text"
            autoComplete="off"
            placeholder="note/name.md"
            value={notePathDraft}
            onChange={(event) => setNotePathDraft(event.currentTarget.value)}
          />
          <TextButton
            variant="danger"
            disabled={actionsDisabled || !notePathDraft.trim()}
            onClick={() => void eraseNote()}
          >
            Erase a note from remote history
          </TextButton>
        </div>
      ) : null}
      {status ? (
        <StatusLine error={status.error} aria-live="polite">
          {status.at ? `${status.at} — ` : ''}{status.message}
        </StatusLine>
      ) : configured && persisted ? (() => {
        const summary = syncStatusSummary({ remote: persisted })
        return (
          <StatusLine error={summary.tone === 'error'}>
            {summary.lines[0]}
          </StatusLine>
        )
      })() : null}
    </section>
  )
}
