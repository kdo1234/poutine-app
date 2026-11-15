/**
 * Remote Sync configuration — device-local, per vault.
 *
 * The remote URL (and optional username) live in app settings under
 * `remoteSyncByVault`, keyed by the stamped vaultId (`vaultSettingsKeyFor`),
 * mirroring `currentUserByVault`. The token (GitHub/GitLab/Gitea PAT) is stored via
 * purpose-scoped secret IPC (Electron `safeStorage` in main), following the
 * apiKeys.ts pattern: device-local, NEVER written to the vault or synced, and
 * never read back by the renderer — helper commands reference it by vault key
 * (`remoteTokenVaultKey`) and main fills it in.
 *
 * One remote maps to exactly one vault — the Swift transport enforces this
 * with the vault id in the remote main's settings/settings.yaml; this module
 * only keys config the same way locally.
 */
import { readSetting } from '../domain/settings/readSetting'
import { writeAppSettingsEntry } from './appSettingsPatch'
import { platformApi, corePlatformApi } from '../platform/platformApi'
import { deleteConfirmationText } from '../platform/confirmDestructive'
import { isRecord } from '../domain/unknownText'
import { defaultVaultSettings, loadVaultSettings, vaultSettingsKeyFor } from './vaultSettings'
import { logRuntimeError } from './logger'

export type RemoteSyncConfig = {
  remoteUrl: string
  username?: string
}

export const remoteSyncByVaultKey = 'remoteSyncByVault'

/** True on platforms with secure storage + the LAN sync helper bridge (Mac desktop). */
export function remoteSyncAvailable(): boolean {
  const api = platformApi()
  return Boolean(api?.setRemoteSyncToken && api.remoteSyncTokenStatus && api.lanSyncCommand)
}

/**
 * PV6: what every delete says while Remote Sync is on for the vault, and what the Remote Sync
 * panel says up front. A deleted file stays in every commit already pushed to the remote.
 */
export const remoteSyncDeleteNotice = 'Remote Sync is on, so this removes it from the vault but not from the remote repository’s history.'
export const remoteSyncHistoryNotice = 'Deleting a note or any other item removes it from the vault, but not from the remote repository’s history: every version already pushed stays there.'
export const remoteSyncPrivacyNotice = 'The repository must be private: Remote Sync asks GitHub, GitLab, Gitea or GitHub Enterprise when you connect and before every push, and refuses to push to a public or internal one.'
/** What the token must be allowed to do on each forge: shown under the token field, which it describes. */
/** J5-2: Gitea and GitLab sign in with the account's username and the token; GitHub needs only the token. */
/** Open shared vault: what the button does, shown while this vault has no remote. */
export const remoteSyncOpenSharedHint = 'Connect links this vault to the repository. Open shared vault instead downloads a vault someone shared with you into a new folder and opens it; the server decides whether you can change it.'
export const remoteSyncUsernameHint = 'Gitea and GitLab need the username of the account the token belongs to. GitHub needs only the token.'
export const remoteSyncTokenScopeHint = 'Token scopes: on GitHub, Contents read and write (or a classic token with repo); on GitLab, write_repository and read_api, which reads the visibility; on Gitea or Forgejo, repository read and write.'

async function readConfigMap(): Promise<Record<string, RemoteSyncConfig>> {
  const settings = await corePlatformApi()?.readAppSettings()
  const raw = readSetting(settings, 'remoteSyncByVault')
  const map: Record<string, RemoteSyncConfig> = {}
  for (const [vaultKey, entry] of Object.entries(raw)) {
    if (!isRecord(entry) || typeof entry.remoteUrl !== 'string' || !entry.remoteUrl) continue
    map[vaultKey] = {
      remoteUrl: entry.remoteUrl,
      ...(typeof entry.username === 'string' && entry.username ? { username: entry.username } : {}),
    }
  }
  return map
}

export async function loadRemoteSyncConfig(vaultKey: string): Promise<RemoteSyncConfig | null> {
  const map = await readConfigMap()
  return map[vaultKey] ?? null
}

/** Whether Remote Sync is on for this vault on this device (configured, on a platform that runs it). */
export async function remoteSyncOn(vaultKey: string): Promise<boolean> {
  return remoteSyncAvailable() && (await loadRemoteSyncConfig(vaultKey)) !== null
}

/** The delete confirm for `label` (undoable unless said otherwise), saying the remote keeps the history while Remote Sync is on. */
export async function objectDeleteConfirmation(label: string, vaultKey: string, undoable = true) {
  return deleteConfirmationText(label, undoable, (await remoteSyncOn(vaultKey)) ? remoteSyncDeleteNotice : undefined)
}

/**
 * PV6: a saved chat lives in the vault, so its delete confirm (which can't be undone) carries the
 * same Remote Sync notice. The vault key comes from the vault's own settings.yaml (read only); a
 * vault whose settings can't be read falls back to its path key, like an unstamped vault.
 */
export async function chatDeleteConfirmation(label: string, vaultPath: string) {
  const settings = await loadVaultSettings(vaultPath).catch((error: unknown) => { logRuntimeError('vault.settings_read_failed', error); return defaultVaultSettings })
  return objectDeleteConfirmation(label, vaultSettingsKeyFor(settings, vaultPath), false)
}

export async function saveRemoteSyncConfig(vaultKey: string, config: RemoteSyncConfig): Promise<void> {
  await writeAppSettingsEntry(remoteSyncByVaultKey, vaultKey, { remoteUrl: config.remoteUrl.trim(), ...(config.username?.trim() ? { username: config.username.trim() } : {}) })
}

export async function clearRemoteSyncConfig(vaultKey: string): Promise<void> {
  await writeAppSettingsEntry(remoteSyncByVaultKey, vaultKey, undefined)
  await deleteRemoteSyncToken(vaultKey)
}

export async function hasRemoteSyncToken(vaultKey: string): Promise<boolean> {
  const api = platformApi()
  if (!api?.remoteSyncTokenStatus) return false
  try {
    return (await api.remoteSyncTokenStatus(vaultKey)).saved
  } catch (error) {
    logRuntimeError('sync.token_status_read_failed', error)
    return false
  }
}

/** `remoteUrl`: the remote this token is for — main binds the stored token to it. */
export async function setRemoteSyncToken(vaultKey: string, token: string, remoteUrl?: string): Promise<void> {
  const api = platformApi()
  if (!api?.setRemoteSyncToken) throw new Error('Secure key storage is not available on this platform.')
  const trimmed = token.trim()
  if (!trimmed) throw new Error('Token is empty.')
  if (remoteUrl?.trim()) await api.setRemoteSyncToken(vaultKey, trimmed, remoteUrl.trim())
  else await api.setRemoteSyncToken(vaultKey, trimmed)
}

export async function deleteRemoteSyncToken(vaultKey: string): Promise<void> {
  const api = platformApi()
  if (!api?.deleteRemoteSyncToken) return
  try {
    await api.deleteRemoteSyncToken(vaultKey)
  } catch {
    // best-effort: a missing remote-sync secret is already deleted
  }
}
