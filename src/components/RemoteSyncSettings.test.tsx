import type { PlatformApi } from '../platform/platformApiTypes'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { DeviceClassContext } from '../app/deviceClassContext'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as destructiveConfirm from '../platform/confirmDestructive'
import { RemoteSyncSettings } from './RemoteSyncSettings'
import { awaitRemoteSyncStatus, sendRemoteSyncCommand } from '../app/remoteSyncAdapter'
import { clearRemoteSyncConfig, loadRemoteSyncConfig, saveRemoteSyncConfig } from '../services/remoteSyncConfig'
import { patchVaultSettings } from '../services/vaultSettingsWrite'
import { loadVaultSettings } from '../services/vaultSettings'
import * as logger from '../services/logger'

let emitLanSyncEvent: ((event: Record<string, unknown>) => void) | undefined
vi.mock('../app/lanSyncAdapter', () => ({
  subscribeLanSyncEvents: (callback: (event: Record<string, unknown>) => void) => { emitLanSyncEvent = callback; return () => undefined },
}))
vi.mock(import('../services/remoteSyncConfig'), async (importOriginal) => ({
  ...(await importOriginal()),
  remoteSyncAvailable: () => true,
  loadRemoteSyncConfig: vi.fn(async () => ({ remoteUrl: 'https://example.invalid/vault.git' })),
  hasRemoteSyncToken: vi.fn(async () => true),
  clearRemoteSyncConfig: vi.fn(),
  saveRemoteSyncConfig: vi.fn(),
  setRemoteSyncToken: vi.fn(),
}))
vi.mock(import('../app/remoteSyncAdapter'), async (importOriginal) => ({
  ...(await importOriginal()),
  sendRemoteSyncCommand: vi.fn(async () => ({ ok: true, commandId: 'cmd-1' })),
  awaitRemoteSyncStatus: vi.fn(async (): Promise<import('../app/lanSyncBridge').LanSyncEvent | null> => ({ kind: 'remote_sync_status', status: 'complete', errorCode: 'matched', message: 'Same vault.' })),
  applyRemoteSyncConfigToHelper: vi.fn(async () => ({ ok: true })),
}))
vi.mock('../services/vaultSettingsWrite', () => ({ patchVaultSettings: vi.fn(async () => ({})) }))
vi.mock(import('../services/vaultSettings'), async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, loadVaultSettings: vi.fn(async () => ({ ...actual.defaultVaultSettings, vaultId: 'vault_x' })) }
})
vi.mock(import('../app/syncStatusStore'), async (importOriginal) => ({
  ...(await importOriginal()),
  useVaultSyncStatus: () => ({ remote: { lastSuccessAt: new Date(Date.now() - 10 * 60_000).toISOString(), lastError: 'Authentication failed.', lastErrorAt: new Date(Date.now() - 5 * 60_000).toISOString() } }),
}))

describe('RemoteSyncSettings vault settings', () => {
  it('logs a failed vault settings read and still shows the saved remote', async () => {
    const logged = vi.spyOn(logger, 'logRuntimeError').mockImplementation(() => undefined)
    vi.mocked(loadVaultSettings).mockRejectedValueOnce(new Error('unreadable'))
    render(<RemoteSyncSettings vaultPath="/vault" />)
    await waitFor(() => expect(logged).toHaveBeenCalledWith('settings.remote_sync_vault_read_failed', expect.any(Error)))
    expect(screen.getByLabelText('Remote repository URL')).toHaveValue('https://example.invalid/vault.git')
  })
})

describe('RemoteSyncSettings persisted status (sync-git #26)', () => {
  it('shows the last remote sync and its open error after a remount, before any live round', async () => {
    render(<RemoteSyncSettings vaultPath="/vault" />)
    const line = await screen.findByText(/Remote: last synced 10 minutes ago; failed 5 minutes ago: Authentication failed\./)
    expect(line.className).toContain('is-error')
  })
})

describe('RemoteSyncSettings privacy and identity (PV6, J5-3)', () => {
  it('says up front that a hosted remote must be private and that deleting keeps the remote history', async () => {
    render(<RemoteSyncSettings vaultPath="/vault" />)
    expect(await screen.findByText(/must be private: Remote Sync asks GitHub, GitLab, Gitea or GitHub Enterprise when you connect and before every push/)).toBeTruthy()
    expect(screen.getByText(/removes it from the vault, but not from the remote repository’s history/)).toBeTruthy()
  })

  it('uses a Windows local-path example on Windows', async () => {
    render(
      <DeviceClassContext.Provider value="windows">
        <RemoteSyncSettings vaultPath="/vault" />
      </DeviceClassContext.Provider>,
    )
    expect((await screen.findByText(/D:\\Drive\\vault.git/)).textContent).toContain('D:\\Drive\\vault.git')
    expect(screen.getByText(/another computer or a NAS/).textContent).toContain('another computer or a NAS')
    expect(screen.queryByText(/\/Volumes\/Drive\/vault.git/)).toBeNull()
  })

  it('describes the token field with the scopes each forge needs, read_api for the GitLab visibility check', async () => {
    render(<RemoteSyncSettings vaultPath="/vault" />)
    const token = await screen.findByLabelText('Remote access token')
    const hint = document.getElementById(token.getAttribute('aria-describedby') ?? '')
    expect(hint).toHaveTextContent('on GitLab, write_repository and read_api')
    expect(hint).toHaveTextContent('on GitHub, Contents read and write')
  })

  it('shows a round that refused a branch pushed as another device as an error', async () => {
    render(<RemoteSyncSettings vaultPath="/vault" />)
    await screen.findByText(/must be private/)
    const refusal = 'Refused b\'s branch on the remote: its device signature doesn\'t verify with b\'s paired key, so another client pushed it as b.'
    act(() => { emitLanSyncEvent?.({ kind: 'remote_sync_status', status: 'error', message: refusal }) })
    expect((await screen.findByText(refusal, { exact: false })).className).toContain('is-error')
  })

  it('keeps its own line when the helper acknowledges the config it was sent', async () => {
    render(<RemoteSyncSettings vaultPath="/vault" />)
    await screen.findByText(/must be private/)
    act(() => { emitLanSyncEvent?.({ kind: 'remote_sync_status', status: 'complete', message: 'Pulled 2 changes.' }) })
    await screen.findByText('Pulled 2 changes.', { exact: false })
    act(() => { emitLanSyncEvent?.({ kind: 'remote_sync_status', status: 'complete', errorCode: 'configured', message: 'Remote Sync configured.' }) })
    expect(screen.queryByText('Remote Sync configured.', { exact: false })).toBeNull()
    expect(screen.getByText('Pulled 2 changes.', { exact: false })).toBeInTheDocument()
  })
})

describe('RemoteSyncSettings actions never stay stuck (J5-1)', () => {
  const remote = 'https://example.invalid/vault.git'
  beforeEach(() => { vi.clearAllMocks() })

  async function renderLoaded() {
    render(<RemoteSyncSettings vaultPath="/vault" />)
    const connect = await screen.findByRole('button', { name: 'Reconnect' })
    await vi.waitFor(() => expect(connect).toHaveProperty('disabled', false))
    return connect
  }

  it.each([
    ['Reconnect', 'Unable to link Remote Sync: Keychain locked', () => vi.mocked(sendRemoteSyncCommand).mockRejectedValueOnce(new Error('Keychain locked'))],
    ['Sync Now', 'Unable to sync with the remote: Keychain locked', () => vi.mocked(sendRemoteSyncCommand).mockRejectedValueOnce(new Error('Keychain locked'))],
    ['Disconnect', 'Unable to disconnect Remote Sync: Keychain locked', () => vi.mocked(clearRemoteSyncConfig).mockRejectedValueOnce(new Error('Keychain locked'))],
  ])('a thrown error from %s shows an error line and frees the buttons', async (button, message, fail) => {
    await renderLoaded()
    fail()
    fireEvent.click(screen.getByRole('button', { name: button }))
    expect((await screen.findByText(message)).className).toContain('is-error')
    expect(screen.queryByText('Checking the remote…')).toBeNull()
    expect(screen.getByRole('button', { name: 'Sync Now' })).toHaveProperty('disabled', false)
  })

  it('says so when Sync now gets no answer in time', async () => {
    await renderLoaded()
    vi.mocked(awaitRemoteSyncStatus).mockResolvedValueOnce(null)
    fireEvent.click(screen.getByRole('button', { name: 'Sync Now' }))
    expect((await screen.findByText(/did not answer within 3 minutes/)).className).toContain('is-error')
  })

  it('keeps Connect off until the vault key has loaded, then saves under that key and starts a round', async () => {
    let finishLoad: (config: { remoteUrl: string }) => void = () => undefined
    vi.mocked(loadRemoteSyncConfig).mockImplementationOnce(() => new Promise((resolve) => { finishLoad = resolve }))
    render(<RemoteSyncSettings vaultPath="/vault" />)
    fireEvent.change(screen.getByLabelText('Remote repository URL'), { target: { value: remote } })
    await vi.waitFor(() => expect(loadRemoteSyncConfig).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: 'Connect' })).toHaveProperty('disabled', true)
    await act(async () => { finishLoad({ remoteUrl: remote }) })
    const connect = await screen.findByRole('button', { name: 'Reconnect' })
    await vi.waitFor(() => expect(connect).toHaveProperty('disabled', false))
    fireEvent.click(connect)
    await vi.waitFor(() => expect(saveRemoteSyncConfig).toHaveBeenCalledWith('vault_x', { remoteUrl: remote }))
    await vi.waitFor(() => expect(sendRemoteSyncCommand).toHaveBeenCalledWith({ command: 'remote_sync_now' }))
  })

  it('sends and saves the username Gitea and GitLab sign in with (J5-2)', async () => {
    const connect = await renderLoaded()
    fireEvent.change(screen.getByLabelText('Remote username'), { target: { value: ' gitea-user ' } })
    fireEvent.click(connect)
    await vi.waitFor(() => expect(saveRemoteSyncConfig).toHaveBeenCalledWith('vault_x', { remoteUrl: remote, username: 'gitea-user' }))
    expect(sendRemoteSyncCommand).toHaveBeenCalledWith(expect.objectContaining({ command: 'remote_sync_verify', remoteUsername: 'gitea-user' }))
    expect(screen.getByText(/Gitea and GitLab need the username/)).toBeInTheDocument()
  })

  it('shows a settings read that failed instead of an empty form', async () => {
    vi.mocked(loadRemoteSyncConfig).mockRejectedValueOnce(new Error('Keychain locked'))
    render(<RemoteSyncSettings vaultPath="/vault" />)
    expect((await screen.findByText('Unable to read this vault’s Remote Sync settings: Keychain locked')).className).toContain('is-error')
  })

  it('hides erasing a note unless the panel passes a callback', async () => {
    render(<RemoteSyncSettings vaultPath="/vault" />)
    await screen.findByRole('button', { name: 'Reconnect' })
    expect(screen.queryByRole('button', { name: 'Erase a note from remote history' })).toBeNull()
  })

  it('previews which commits would change, confirms, then erases the note', async () => {
    const confirm = vi.spyOn(destructiveConfirm, 'confirmDestructiveAction').mockResolvedValue(true)
    const onErase = vi.fn()
      .mockResolvedValueOnce({ ok: true, message: '2 commits would change. Nothing was pushed.', rewrittenCommits: 2 })
      .mockResolvedValueOnce({ ok: true, message: 'Erased note/a.md.', rewrittenCommits: 2 })
    render(<RemoteSyncSettings vaultPath="/vault" onEraseNoteFromRemoteHistory={onErase} />)
    await screen.findByRole('button', { name: 'Erase a note from remote history' })
    fireEvent.change(screen.getByLabelText('Note to erase from remote history'), { target: { value: ' note/a.md ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Erase a note from remote history' }))
    await vi.waitFor(() => expect(onErase).toHaveBeenNthCalledWith(1, 'note/a.md', true))
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Erase a note from remote history', message: expect.stringContaining('2 commits would change') }))
    await vi.waitFor(() => expect(onErase).toHaveBeenNthCalledWith(2, 'note/a.md', false))
    expect(await screen.findByText('Erased note/a.md.')).toBeTruthy()
    confirm.mockRestore()
  })

  it('names Remote Sync in the disconnect result and the URL example (CW7)', async () => {
    await renderLoaded()
    expect(screen.getByLabelText('Remote repository URL').getAttribute('placeholder')).toBe('https://github.com/you/vault.git')
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(await screen.findByText('Remote Sync disconnected. The repository was left unchanged.')).toBeTruthy()
  })
})

describe('RemoteSyncSettings shared vaults keep chats on their device', () => {
  beforeEach(() => { vi.clearAllMocks(); window.poutine = undefined })

  async function renderConnectable() {
    render(<RemoteSyncSettings vaultPath="/vault" />)
    const connect = await screen.findByRole('button', { name: 'Reconnect' })
    await vi.waitFor(() => expect(connect).toHaveProperty('disabled', false))
    return connect
  }

  it('Connect marked shared refuses history with chats and sets nothing', async () => {
    const keepChatsLocal = vi.fn(async () => ({ ok: true }))
    for (const [vaultHistoryHasChats, refusal] of [
      [vi.fn(async () => true), /history holds chats, and they would go to everyone with access/],
      [vi.fn(async () => { throw new Error('git failed') }), /history couldn't be checked for chats/],
    ] as const) {
      window.poutine = { vaultHistoryHasChats, keepChatsLocal } as unknown as PlatformApi
      const { unmount } = render(<RemoteSyncSettings vaultPath="/vault" />)
      const connect = await screen.findByRole('button', { name: 'Reconnect' })
      await vi.waitFor(() => expect(connect).toHaveProperty('disabled', false))
      fireEvent.click(screen.getByLabelText('Other people can use this repository'))
      fireEvent.click(connect)
      expect((await screen.findByText(refusal)).className).toContain('is-error')
      expect(patchVaultSettings).not.toHaveBeenCalled()
      expect(keepChatsLocal).not.toHaveBeenCalled()
      expect(saveRemoteSyncConfig).not.toHaveBeenCalled()
      unmount()
    }
  })

  it('clean history sets the flag before verifying', async () => {
    const keepChatsLocal = vi.fn(async () => ({ ok: true }))
    window.poutine = { vaultHistoryHasChats: vi.fn(async () => false), keepChatsLocal } as unknown as PlatformApi
    const connect = await renderConnectable()
    fireEvent.click(screen.getByLabelText('Other people can use this repository'))
    fireEvent.click(connect)
    await vi.waitFor(() => expect(sendRemoteSyncCommand).toHaveBeenCalled())
    expect(patchVaultSettings).toHaveBeenCalledWith('/vault', { sharedVault: true })
    expect(keepChatsLocal).toHaveBeenCalledWith('/vault')
    expect(vi.mocked(patchVaultSettings).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(sendRemoteSyncCommand).mock.invocationCallOrder[0] ?? 0)
    expect(await screen.findByText('Chats in this vault stay on the device that started them.')).toBeTruthy()
  })

  it('iOS shows no checkbox', async () => {
    await renderConnectable()
    expect(screen.getByLabelText('Remote repository URL')).toHaveValue('https://example.invalid/vault.git')
    expect(screen.queryByLabelText('Other people can use this repository')).toBeNull()
  })
})
