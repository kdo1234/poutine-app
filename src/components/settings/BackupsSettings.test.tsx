import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { BackupsSettings } from './BackupsSettings'

describe('BackupsSettings', () => {
  it('shows the Backups heading and Back Up Now calls onCreateGitArchive', async () => {
    const onCreateGitArchive = vi.fn(() => Promise.resolve({ ok: true as const, path: 'fixtures/poutine-260602-123456.tgz' }))
    render(<BackupsSettings
      workspaceReady
      vaultPath="fixtures/poutine"
      platform={{ isMobile: false, isWindows: false }}
      onCreateGitArchive={onCreateGitArchive}
      onListGitArchives={vi.fn(() => Promise.resolve({ ok: true as const, archives: [], extracts: [] }))}
      onExtractGitArchive={vi.fn(() => Promise.resolve({ ok: true as const, path: 'fixtures/poutine-260602-123456.unpacked' }))}
      onRestoreGitArchiveExtract={vi.fn(() => Promise.resolve({ ok: true as const, backupPath: 'fixtures/poutine-260602-123457.tgz' }))}
      onRestoreGitArchiveExtractFresh={vi.fn(() => Promise.resolve({ ok: true as const, backupPath: 'fixtures/poutine-260602-123457.tgz' }))}
      onDeleteGitArchiveItem={vi.fn(() => Promise.resolve({ ok: true as const }))}
    />)
    expect(screen.getByRole('heading', { name: 'Backups', level: 2 })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back Up Now' }))
    await waitFor(() => expect(onCreateGitArchive).toHaveBeenCalledTimes(1))
  })
})
