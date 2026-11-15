import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { GitRepoBackupPrompt, type GitRepoBackupPromptState } from './GitRepoBackupPrompt'
import { GIT_BACKUP_REMINDER_DAYS, gitBackupReminderBody } from './gitBackupReminderPolicy'

// The backup reminder dialog as the user sees it: its lead sentence is the policy's wording
// (the same window the status check uses), never a duration typed into the dialog.

const status = { ok: true, needsBackup: true, latestCommit: 'abcdef1234567', latestCommitAt: '2026-10-01T10:00:00.000Z' } as unknown as GitRepoBackupPromptState

function renderPrompt(overrides: Partial<Parameters<typeof GitRepoBackupPrompt>[0]> = {}) {
  const onCreateBackup = vi.fn()
  const onDismiss = vi.fn()
  render(<GitRepoBackupPrompt open status={status} phase="idle" error={null} onCreateBackup={onCreateBackup} onDismiss={onDismiss} {...overrides} />)
  return { onCreateBackup, onDismiss }
}

describe('GitRepoBackupPrompt', () => {
  it('words the reminder with the policy sentence and its window, not a duration of its own', () => {
    renderPrompt()
    const dialog = screen.getByRole('dialog', { name: 'Back up your vault' })
    expect(dialog).toHaveTextContent(gitBackupReminderBody())
    expect(dialog).toHaveTextContent(`last ${GIT_BACKUP_REMINDER_DAYS} days`)
    expect(dialog.textContent).not.toMatch(/24 hours|\b1 day\b/u)
    // Only the policy's own day count appears as a duration.
    expect([...(dialog.textContent ?? '').matchAll(/\b(\d+) (?:hours?|days?)\b/gu)].map((match) => match[1])).toEqual([String(GIT_BACKUP_REMINDER_DAYS)])
  })

  it('shows the latest commit and offers Later and Create Backup', async () => {
    const user = userEvent.setup()
    const { onCreateBackup, onDismiss } = renderPrompt()
    expect(screen.getByText(/Latest commit abcdef1/u)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Later' }))
    await user.click(screen.getByRole('button', { name: 'Create Backup' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(onCreateBackup).toHaveBeenCalledTimes(1)
  })

  it('disables both actions while a backup is created and shows an error', () => {
    renderPrompt({ phase: 'creating', error: 'Disk full' })
    expect(screen.getByRole('button', { name: 'Creating…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Later' })).toBeDisabled()
    expect(screen.getByText('Disk full')).toBeInTheDocument()
  })
})
