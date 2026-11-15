import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { appSettingsForTestVault, installWorkspaceApi, setupAppTestLifecycle } from '../test/appTestUtils'
import { defaultVaultSettings, serializeVaultSettings } from '../services/vaultSettings'
import App from '../App'

const dayMs = 24 * 60 * 60 * 1000

function installVaultNeedingBackup(options: { createdAt: string; currentUserId: string }) {
  const api = installWorkspaceApi()
  api.__vault.writeSettings('settings.yaml', serializeVaultSettings({
    ...defaultVaultSettings,
    currentUserId: options.currentUserId,
    vaultId: 'vault_test_vault',
    createdAt: options.createdAt,
    name: 'vault',
  }))
  // The current user is device-local app state keyed by vault id.
  api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', {
    currentUserByVault: options.currentUserId ? { vault_test_vault: options.currentUserId } : {},
  }))
  const gitRepoBackupStatus = vi.fn(async () => ({
    ok: true as const,
    needsBackup: true,
    latestCommit: 'abcdef1234567',
    latestCommitAt: new Date().toISOString(),
    archiveCount: 0,
  }))
  Object.assign(api, { gitRepoBackupStatus })
  return { api, gitRepoBackupStatus }
}

async function renderAndSettle() {
  render(<App />)
  await screen.findByRole('button', { name: /^tasks$/i })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300))
  })
}

describe('backup reminder overlay', () => {
  setupAppTestLifecycle()

  it('does not nag about backups on a brand-new vault', async () => {
    installVaultNeedingBackup({ createdAt: new Date(Date.now() - dayMs).toISOString(), currentUserId: 'person_me' })
    await renderAndSettle()
    expect(screen.queryByRole('dialog', { name: /back up/i })).not.toBeInTheDocument()
  })

  it('does not nag about backups while onboarding (no current user yet)', async () => {
    installVaultNeedingBackup({ createdAt: '2026-01-01T00:00:00.000Z', currentUserId: '' })
    await renderAndSettle()
    expect(screen.queryByRole('dialog', { name: /back up/i })).not.toBeInTheDocument()
  })

  it('reminds about backups on an established vault in plain language', async () => {
    const { gitRepoBackupStatus } = installVaultNeedingBackup({ createdAt: '2026-01-01T00:00:00.000Z', currentUserId: 'person_me' })
    render(<App />)
    const dialog = await screen.findByRole('dialog', { name: /back up your vault/i })
    expect(gitRepoBackupStatus).toHaveBeenCalled()
    expect(dialog).toHaveTextContent(/last 5 days/i)
    expect(dialog.textContent ?? '').not.toMatch(/tgz|git repo/i)
    await waitFor(() => expect(screen.getByRole('button', { name: /create backup/i })).toBeEnabled())
  })

  it('shows the reminder in the shared centered popup, which Escape dismisses like Later', async () => {
    installVaultNeedingBackup({ createdAt: '2026-01-01T00:00:00.000Z', currentUserId: 'person_me' })
    render(<App />)
    const dialog = await screen.findByRole('dialog', { name: /back up your vault/i })
    expect(dialog).toHaveClass('popup-frame', 'git-repo-backup-dialog')
    expect(dialog).toContainElement(screen.getByRole('button', { name: /later/i }))
    // The dialog can be in the DOM before its overlay layer opens (a passive effect, late under
    // a loaded gate); an Escape sent before then reaches no layer. The layer's first act is to
    // take focus into the modal (modalLayer.ts openOverlayLayer), so wait for that.
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement | null))

    fireEvent.keyDown(dialog, { key: 'Escape' })

    await waitFor(() => expect(screen.queryByRole('dialog', { name: /back up your vault/i })).not.toBeInTheDocument())
  })
})
