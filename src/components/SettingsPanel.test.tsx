import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { referenceDraftDisplay } from '../domain/referenceDraft'
import { missingObjectLabel } from '../domain/liveObjectLabel'
import { vaultConfigReloadRequestedEvent } from '../app/vaultConfigFileErrors'
import { DeviceClassContext } from '../app/deviceClassContext'
import { mlxCatalogLoadingMessage, mlxUnavailableOnDeviceMessage, resetMlxAvailabilityForTests, setMlxCatalogStatus } from '../domain/modelAvailability'
import type { BackupFolderInfo, GitRepoArchiveSaved, GitRepoRestoreResult, VaultArchiveOperationEvent } from '../platform/gitPlatformTypes'
import { SettingsPanel, type SettingsPanelProps } from './SettingsPanel'
import { baseProps } from './settingsPanelTestProps'
import * as destructiveConfirm from '../platform/confirmDestructive'
import { publishAppNotice, resetAppNoticesForTest, useAppNotices } from '../app/appNoticeStore'
import { appSettingsRecoveryNotice } from '../domain/appSettingsRecovery'
import { vaultFileErrorNotice } from '../domain/appNotices'
import { scalarText } from '../domain/scalarText'
vi.mock('./lazyEditors', () => ({
  CodeTextEditor: ({ ariaLabel }: { ariaLabel: string }) => <textarea aria-label={ariaLabel} readOnly />,
}))

const settingsControlsCss = readFileSync(resolve(__dirname, '../styles/settings-controls.css'), 'utf8')
const savedArchiveName = 'PoutineVault-git-repo-260602-123456.tgz'

function savedArchive(path: string) {
  return { name: savedArchiveName, path, updatedAt: '', size: 100 }
}

function unpackedExtract(path: string) {
  return {
    name: 'PoutineVault-git-repo-260602-123456.unpacked',
    path,
    updatedAt: '',
    size: 0,
    files: [{ path: '.git/HEAD', updatedAt: '', size: 21 }],
  }
}

function listSavedArchive(path: string) {
  return vi.fn(async () => ({
    ok: true as const,
    archives: [savedArchive(path)],
    extracts: [],
  }))
}

function listUnpackedExtract(path: string) {
  return vi.fn(async () => ({
    ok: true as const,
    archives: [],
    extracts: [unpackedExtract(path)],
  }))
}

function renderWithSavedArchive(
  archivePath: string,
  overrides: Partial<SettingsPanelProps> = {},
  deviceClass?: 'iphone',
) {
  const onListGitArchives = listSavedArchive(archivePath)
  const panel = <SettingsPanel {...baseProps({ onListGitArchives, ...overrides })} />
  return {
    onListGitArchives,
    ...render(deviceClass ? <DeviceClassContext.Provider value={deviceClass}>{panel}</DeviceClassContext.Provider> : panel),
  }
}

function renderWithUnpackedExtract(extractPath: string, overrides: Partial<SettingsPanelProps> = {}) {
  const onListGitArchives = listUnpackedExtract(extractPath)
  return {
    onListGitArchives,
    ...render(<SettingsPanel {...baseProps({ onListGitArchives, ...overrides })} />),
  }
}

describe('SettingsPanel', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    resetMlxAvailabilityForTests()
  })

  it('a current user that\'s gone reads Missing', () => {
    const gone = referenceDraftDisplay('person_gone', 'person', () => missingObjectLabel)
    render(<SettingsPanel {...baseProps({ currentUserField: <input aria-label="Current user" readOnly value={gone} /> })} />)
    expect(screen.getByLabelText('Current user')).toHaveValue('Missing')
  })

  it('keeps the vault path tooltip on Mac', () => {
    render(<SettingsPanel {...baseProps()} />)

    const vaultButton = screen.getByRole('button', { name: /current vault: fixtures\/poutine/i })
    expect(vaultButton).toHaveAttribute(
      'data-tooltip',
      'fixtures/poutine',
    )
    expect(vaultButton).toHaveClass('button-no-sticky-focus')
  })

  it('local embedding Ollama: indexes automatically on AC power, no consent toggle, says it stays on this device', () => {
    render(<SettingsPanel {...baseProps({ backgroundEmbeddingConsent: true, onBackgroundEmbeddingConsentChange: vi.fn() })} />)
    expect(screen.queryByRole('checkbox', { name: /send vault text/i })).toBeNull()
    expect(screen.getByText(/automatically while this computer is plugged in/i)).toBeInTheDocument()
    expect(screen.getByText(/stays on this device/i)).toBeInTheDocument()
  })

  it('remote embedding Ollama: names the host, never claims it stays on this device, asks for consent', () => {
    const onBackgroundEmbeddingConsentChange = vi.fn()
    render(<SettingsPanel {...baseProps({ ollamaBaseUrl: 'http://192.168.1.20:11434', backgroundEmbeddingConsent: false, onBackgroundEmbeddingConsentChange })} />)
    expect(screen.queryByText(/stays on this device/i)).toBeNull()
    const toggle = screen.getByRole('checkbox', { name: /send vault text to 192\.168\.1\.20:11434/i })
    expect(toggle).not.toBeChecked()
    fireEvent.click(toggle)
    expect(onBackgroundEmbeddingConsentChange).toHaveBeenCalledWith(true)
  })

  it('uses settings field styling for the model chooser', () => {
    render(<SettingsPanel {...baseProps()} />)

    const chooser = screen.getByRole('combobox', { name: /^model$/i })
    expect(chooser).toHaveClass('settings-select')
    expect(chooser.closest('.settings-model-chooser')).toHaveClass('settings-chooser-surface')
    expect(chooser.closest('.settings-model-chooser')?.querySelector('.settings-chooser-chevron')).toBeInTheDocument()
    const vaultButton = screen.getByRole('button', { name: /open or create vault/i })
    expect(vaultButton).toHaveClass('settings-chooser-surface')
    expect(vaultButton.querySelector('.settings-chooser-chevron')).toBeInTheDocument()
    expect(settingsControlsCss).toMatch(/\.settings-chooser-surface\s*{[^}]*background:\s*var\(--panel-2\);[^}]*background-color:\s*var\(--panel-2\);/s)
    expect(settingsControlsCss).toMatch(/\.settings-model-chooser \.settings-select\s*{[^}]*background:\s*transparent;[^}]*background-color:\s*transparent;/s)
    expect(settingsControlsCss).toMatch(/\.settings-model-chooser\.settings-chooser-surface:focus-within\s*{[^}]*border-color:\s*var\(--button-hover-border\);/s)
    expect(settingsControlsCss).not.toMatch(/\.settings-model-chooser \.settings-select:focus\s*{[^}]*background-color:\s*var\(--button-hover-bg\);/s)
  })

  it('says Ollama sharing with paired devices is off and never opens Ollama to the network', () => {
    render(<SettingsPanel {...baseProps()} />)

    const note = screen.getByText(/paired iPhones and iPads/i)
    expect(note.textContent).toMatch(/is off/)
    expect(note.textContent).toMatch(/encrypted LAN sync link/)
    expect(note.textContent).not.toMatch(/0\.0\.0\.0|launchctl|npm run/)
  })

  it('edits and validates the local Ollama base URL through /api/tags', async () => {
    const onOllamaBaseUrlChange = vi.fn()
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = scalarText(input)
      if (url.endsWith('/api/tags')) {
        return new Response(JSON.stringify({ models: [{ name: 'qwen3.6:27b' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.endsWith('/api/ps')) {
        return new Response(JSON.stringify({ models: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('not found', { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<SettingsPanel {...baseProps({ onOllamaBaseUrlChange })} />)

    const input = screen.getByLabelText('Ollama Base URL')
    fireEvent.change(input, { target: { value: ' http://ollama.test:11434/ ' } })
    fireEvent.click(screen.getByRole('button', { name: /^validate$/i }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('http://ollama.test:11434/api/tags', expect.any(Object)))
    expect(fetchMock).toHaveBeenCalledWith('http://ollama.test:11434/api/ps', expect.any(Object))
    expect(onOllamaBaseUrlChange).toHaveBeenCalledWith('http://ollama.test:11434')
    await waitFor(() => expect(screen.getByText('Connected. 1 installed model found.')).toBeInTheDocument())

    vi.unstubAllGlobals()
  })

  it('does not commit an Ollama Base URL that is not http(s) with a host, and notes a LAN host', () => {
    const onOllamaBaseUrlChange = vi.fn()
    const { rerender } = render(<SettingsPanel {...baseProps({ onOllamaBaseUrlChange })} />)
    const input = screen.getByLabelText('Ollama Base URL')
    fireEvent.change(input, { target: { value: 'ftp://mac.local' } })
    fireEvent.blur(input)
    expect(onOllamaBaseUrlChange).not.toHaveBeenCalled()
    expect(screen.getByText(/must start with http/)).toBeInTheDocument()
    expect(screen.queryByText(/over the network, not this device/)).toBeNull()
    rerender(<SettingsPanel {...baseProps({ onOllamaBaseUrlChange, ollamaBaseUrl: 'http://192.168.1.20:11434' })} />)
    expect(screen.getByText(/192\.168\.1\.20:11434 over the network/)).toBeInTheDocument()
  })

  it('renders recovery action buttons with concise labels and icons', () => {
    render(<SettingsPanel {...baseProps()} />)

    const reindexButton = screen.getByRole('button', { name: /^rebuild index$/i })
    const diagnosticsButton = screen.getByRole('button', { name: /^export diagnostics$/i })
    expect(reindexButton.querySelector('.lucide-refresh-cw')).toBeInTheDocument()
    expect(diagnosticsButton.querySelector('.lucide-package-open')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^export diagnostic bundle$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^export debug log$/i })).not.toBeInTheDocument()
  })

  it('offers a reset for tab group and menu view state', () => {
    const onResetViewState = vi.fn()
    render(<SettingsPanel {...baseProps({ onResetViewState })} />)

    fireEvent.click(screen.getByRole('button', { name: /reset tabs, groups, and menu/i }))

    const resetButton = screen.getByRole('button', { name: /reset tabs, groups, and menu/i })
    expect(resetButton.querySelector('.text-button-icon .lucide-rotate-ccw')).toBeInTheDocument()
    expect(resetButton.querySelector('.text-button-label')).toHaveTextContent('Reset Tabs, Groups, and Menu')
    expect(onResetViewState).toHaveBeenCalledTimes(1)
  })

  it('groups security authentication copy with the checkbox control', () => {
    const onLockEnabledChange = vi.fn()
    render(<SettingsPanel {...baseProps({
      lockEnabled: false,
      onLockEnabledChange,
      biometricType: 'none',
    })} />)

    const securitySection = screen.getByRole('heading', { name: /^security$/i }).closest('.settings-section') as HTMLElement
    const checkbox = within(securitySection).getByRole('checkbox', { name: /require authentication/i })
    const authRow = checkbox.closest('.settings-security-auth-row') as HTMLElement

    expect(authRow).toBeInTheDocument()
    expect(within(authRow).getByText('Require authentication')).toBeInTheDocument()
    expect(within(authRow).getByText('Touch ID or password will be used to unlock.')).toBeInTheDocument()

    fireEvent.click(checkbox)
    expect(onLockEnabledChange).toHaveBeenCalledWith(true)
  })

  it('creates a git repo archive from the backups section and shows the saved path', async () => {
    const onCreateGitArchive = vi.fn(async () => ({ ok: true as const, path: 'fixtures/poutine-260602-123456.tgz' }))
    const previous = window.poutine
    const notify = vi.fn(async () => ({ ok: true as const }))
    window.poutine = { notify } as unknown as Window['poutine']
    try {
      render(<SettingsPanel {...baseProps({ onCreateGitArchive })} />)

      fireEvent.click(screen.getByRole('button', { name: /^back up now$/i }))

      expect(onCreateGitArchive).toHaveBeenCalledTimes(1)
      expect(await screen.findByText('Backup saved in fixtures.')).toBeInTheDocument()
      expect(screen.queryByText(/tgz/iu)).not.toBeInTheDocument()
      expect(notify).toHaveBeenCalledWith({ kind: 'backup-saved', title: 'Backup saved', body: 'Backup saved in fixtures.' })
    } finally {
      window.poutine = previous
    }
  })

  it('lists, unpacks, browses, and restores git repo backups', async () => {
    const onListGitArchives = vi.fn(async () => ({
      ok: true as const,
      archives: [
        { name: 'PoutineVault-git-repo-260602-123456.tgz', path: '/vault-parent/PoutineVault-git-repo-260602-123456.tgz', updatedAt: '', size: 1.5 * 1024 * 1024 },
      ],
      extracts: [
        {
          name: 'PoutineVault-git-repo-260602-123456.unpacked',
          path: '/vault-parent/PoutineVault-git-repo-260602-123456.unpacked',
          updatedAt: '',
          size: 0,
          files: [{ path: '.git/HEAD', updatedAt: '', size: 21 }],
        },
      ],
    }))
    const onExtractGitArchive = vi.fn(async () => ({ ok: true as const, path: '/vault-parent/PoutineVault-git-repo-260602-123456.unpacked' }))
    const onRestoreGitArchiveExtract = vi.fn(async () => ({
      ok: true as const,
      backupPath: '/vault-parent/PoutineVault-git-repo-260602-123458.tgz',
      restoredCommit: { hash: 'def456', shortHash: 'def456', committedAt: '2026-06-02T12:10:00Z', subject: 'main backup commit' },
      leftovers: { folder: '/vault-parent/PoutineVault restore leftovers 2026-06-02', count: 3 },
    }))
    const onRestoreGitArchiveExtractFresh = vi.fn(async () => ({
      ok: true as const,
      backupPath: '/vault-parent/PoutineVault-git-repo-260602-123458.tgz',
      restoredCommit: { hash: 'abc123', shortHash: 'abc123', committedAt: '2026-06-02T12:00:00Z', subject: 'Restore vault from backup' },
    }))
    const onShowRestoreLeftovers = vi.fn(async () => undefined)
    render(<SettingsPanel {...baseProps({ onListGitArchives, onExtractGitArchive, onRestoreGitArchiveExtract, onRestoreGitArchiveExtractFresh, onShowRestoreLeftovers })} />)

    const backupLabel = `Backup from ${new Date(2026, 5, 2, 12, 34, 56).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
    expect(await screen.findByText(backupLabel)).toBeInTheDocument()
    expect(screen.getByRole('region', { name: /backups/i }).textContent ?? '').not.toMatch(/tgz/iu)
    expect(screen.getByText('Size 1.6 MB')).toBeInTheDocument()
    expect(screen.getByText('1 file')).toBeInTheDocument()
    expect(screen.queryByText('/vault-parent/PoutineVault-git-repo-260602-123456.tgz')).not.toBeInTheDocument()
    expect(screen.queryByText('/vault-parent/PoutineVault-git-repo-260602-123456.unpacked')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /^unpack$/i }))
    expect(onExtractGitArchive).toHaveBeenCalledWith('/vault-parent/PoutineVault-git-repo-260602-123456.tgz')
    expect(await screen.findByText('Backup unpacked to /vault-parent/PoutineVault-git-repo-260602-123456.unpacked.')).toBeInTheDocument()

    expect(screen.getByText('.git/HEAD')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^hide$/i })).toBeInTheDocument()

    expect(screen.queryByRole('button', { name: /^prepare$/i })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^restore$/i }))
    expect(onRestoreGitArchiveExtract).toHaveBeenCalledWith('/vault-parent/PoutineVault-git-repo-260602-123456.unpacked')
    expect(await screen.findByText(/Restored to def456/)).toBeInTheDocument()
    // SY3: the files the backup does not hold were moved, and the result says where.
    expect(screen.getByText(/Moved 3 files the backup does not hold to \/vault-parent\/PoutineVault restore leftovers 2026-06-02\./)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^show leftovers$/i }))
    expect(onShowRestoreLeftovers).toHaveBeenCalledWith('/vault-parent/PoutineVault restore leftovers 2026-06-02')
    // SY16/SY17: the restore says only the exec bit is kept, and empty folders are not.
    expect(screen.getByText(/executable bit\. Other permissions .* and empty folders are not kept/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /^restore without history…$/i }))
    expect(onRestoreGitArchiveExtractFresh).toHaveBeenCalledWith('/vault-parent/PoutineVault-git-repo-260602-123456.unpacked')
    expect(await screen.findByText(/Restored the backup from/)).toBeInTheDocument()
    // A restore that moved nothing aside offers nothing to show.
    expect(screen.queryByRole('button', { name: /^show leftovers$/i })).not.toBeInTheDocument()
  })

  it.each([
    [/^restore$/i, 'onRestoreGitArchiveExtract'],
    [/^restore without history…$/i, 'onRestoreGitArchiveExtractFresh'],
  ] as const)('hands the typed backup password to %s so the safety backup can be encrypted (SY9)', async (button, prop) => {
    const extractPath = '/vault-parent/PoutineVault-git-repo-260602-123456.unpacked'
    const restore = vi.fn(async () => ({ ok: true as const }))
    renderWithUnpackedExtract(extractPath, { [prop]: restore })
    fireEvent.change(screen.getByLabelText('Backup password (optional)'), { target: { value: 'correct horse' } })
    fireEvent.click(await screen.findByRole('button', { name: button }))
    await waitFor(() => expect(restore).toHaveBeenCalledWith(extractPath, { password: 'correct horse' }))
  })

  it('keeps backup action labels stable while unpacking a saved backup', async () => {
    const archivePath = '/vault-parent/PoutineVault-git-repo-260602-123456.tgz'
    let finishExtract: (value: { ok: true; path: string }) => void = () => undefined
    const onExtractGitArchive = vi.fn(() => new Promise<{ ok: true; path: string }>((resolve) => { finishExtract = resolve }))
    const onListGitArchives = vi.fn(async () => ({
      ok: true as const,
      archives: [{ name: 'PoutineVault-git-repo-260602-123456.tgz', path: archivePath, updatedAt: '', size: 100 }],
      extracts: [],
    }))
    render(<SettingsPanel {...baseProps({ onListGitArchives, onExtractGitArchive })} />)

    fireEvent.click(await screen.findByRole('button', { name: /^unpack$/i }))

    await waitFor(() => expect(onExtractGitArchive).toHaveBeenCalledWith(archivePath))
    expect(screen.getByRole('button', { name: /^back up now$/i })).toBeEnabled()
    expect(screen.queryByRole('button', { name: /^working…$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^unpacking…$/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^unpack$/i })).toBeDisabled()

    finishExtract({ ok: true as const, path: '/vault-parent/PoutineVault-git-repo-260602-123456.unpacked' })
    expect(await screen.findByText('Backup unpacked to /vault-parent/PoutineVault-git-repo-260602-123456.unpacked.')).toBeInTheDocument()
  })

  it('adds a Reveal action to saved backups on Mac', async () => {
    const archivePath = '/vault-parent/PoutineVault-git-repo-260602-123456.tgz'
    const onOpenGitArchiveItem = vi.fn(async () => ({ ok: true as const }))
    renderWithSavedArchive(archivePath, { onOpenGitArchiveItem })

    const revealButton = await screen.findByRole('button', { name: /^reveal$/i })
    expect(revealButton.querySelector('.lucide-folder-open')).toBeInTheDocument()

    fireEvent.click(revealButton)

    expect(onOpenGitArchiveItem).toHaveBeenCalledWith(archivePath)
  })

  it('labels the saved backup open action as Share on mobile', async () => {
    const archivePath = '/mobile/Sources/PoutineVault-git-repo-260602-123456.tgz'
    const onOpenGitArchiveItem = vi.fn(async () => ({ ok: true as const }))
    renderWithSavedArchive(archivePath, { onOpenGitArchiveItem }, 'iphone')

    const shareButton = await screen.findByRole('button', { name: /^share$/i })
    expect(shareButton.querySelector('.lucide-share-2')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^inspect$/i })).not.toBeInTheDocument()

    fireEvent.click(shareButton)

    expect(onOpenGitArchiveItem).toHaveBeenCalledWith(archivePath)
  })

  it('keeps unpacked backup action labels stable while operations run', async () => {
    const extractPath = '/vault-parent/PoutineVault-git-repo-260602-123456.unpacked'
    const pending = new Promise<{ ok: true; backupPath: string }>(() => undefined)
    const onRestoreGitArchiveExtractFresh = vi.fn(() => pending)
    renderWithUnpackedExtract(extractPath, { onRestoreGitArchiveExtractFresh })

    fireEvent.click(await screen.findByRole('button', { name: /^restore without history…$/i }))

    await waitFor(() => expect(onRestoreGitArchiveExtractFresh).toHaveBeenCalledWith(extractPath))
    expect(screen.queryByRole('button', { name: /^prepare$/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^restore$/i })).toBeDisabled()
    expect(screen.getByRole('button', { name: /^restore without history…$/i })).toBeDisabled()
    expect(screen.queryByRole('button', { name: /^preparing…$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^restoring…$/i })).not.toBeInTheDocument()
  })

  it('shows a backup another window runs, with its progress, and cancels it from here (iOS, APP-5)', async () => {
    let emit: ((operation: VaultArchiveOperationEvent) => void) | null = null
    const onArchiveOperation = vi.fn((callback: (operation: VaultArchiveOperationEvent) => void) => {
      emit = callback
      return () => { emit = null }
    })
    const onCancelBackupOperation = vi.fn(async () => undefined)
    render(<SettingsPanel {...baseProps({ onArchiveOperation, onCancelBackupOperation })} />)
    expect(onArchiveOperation).toHaveBeenCalledTimes(1)

    act(() => emit?.({ state: 'running', kind: 'backup', message: 'Packing objects', thisWindow: false }))
    expect(screen.getByText('Another window is making a backup: Packing objects')).toHaveAttribute('role', 'status')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancelBackupOperation).toHaveBeenCalledTimes(1)

    act(() => emit?.({ state: 'idle', thisWindow: false }))
    expect(screen.queryByText(/Another window/u)).not.toBeInTheDocument()
    // This window's own operation shows as its own progress, not as another window's.
    act(() => emit?.({ state: 'running', kind: 'extract', thisWindow: true }))
    expect(screen.queryByText(/Another window/u)).not.toBeInTheDocument()
  })

  it('shows the cause of a failed backup and leaves the running state (R14)', async () => {
    const onCreateGitArchive = vi.fn(async (): Promise<GitRepoArchiveSaved> => { throw new Error('tar failed') })
    render(<SettingsPanel {...baseProps({ onCreateGitArchive })} />)

    fireEvent.click(screen.getByRole('button', { name: /^back up now$/i }))

    expect(await screen.findByText('tar failed')).toHaveClass('is-error')
    expect(screen.getByRole('button', { name: /^back up now$/i })).toBeEnabled()
    expect(screen.queryByText(/Backup saved/u)).not.toBeInTheDocument()
  })

  it('shows nothing as failed or saved when the backup was cancelled', async () => {
    const onCreateGitArchive = vi.fn(async (): Promise<GitRepoArchiveSaved> => ({ ok: false, reason: 'cancelled' }))
    render(<SettingsPanel {...baseProps({ onCreateGitArchive })} />)

    fireEvent.click(screen.getByRole('button', { name: /^back up now$/i }))

    await waitFor(() => expect(screen.getByRole('button', { name: /^back up now$/i })).toBeEnabled())
    expect(screen.queryByText(/cancelled|Backup saved/iu)).not.toBeInTheDocument()
  })

  it('shows a failed restore as an error, never as restored (R14)', async () => {
    const extractPath = '/vault-parent/PoutineVault-git-repo-260602-123456.unpacked'
    const onRestoreGitArchiveExtract = vi.fn(async (): Promise<GitRepoRestoreResult> => { throw new Error('A sync is in progress. Please wait for sync to finish before restoring.') })
    renderWithUnpackedExtract(extractPath, { onRestoreGitArchiveExtract })

    fireEvent.click(await screen.findByRole('button', { name: /^restore$/i }))

    expect(await screen.findByText('A sync is in progress. Please wait for sync to finish before restoring.')).toHaveClass('is-error')
    expect(screen.queryByText(/history restored/iu)).not.toBeInTheDocument()
  })

  it('shows a failed backup location reset instead of a reset location (R14)', async () => {
    const onGetBackupFolderInfo = vi.fn(async () => ({ path: 'fixtures/Backups', type: 'custom' }))
    const onClearCustomBackupFolder = vi.fn(async (): Promise<BackupFolderInfo | null> => { throw new Error('Unable to write settings.') })
    render(<SettingsPanel {...baseProps({ onGetBackupFolderInfo, onClearCustomBackupFolder, onPickBackupFolder: vi.fn() })} />)

    const backupsSection = screen.getByRole('heading', { name: /^backups$/i }).closest('.settings-section') as HTMLElement
    expect(await within(backupsSection).findByText('fixtures/Backups')).toBeInTheDocument()
    fireEvent.click(within(backupsSection).getByRole('button', { name: /^reset$/i }))

    expect(await within(backupsSection).findByText('Unable to write settings.')).toBeInTheDocument()
    expect(within(backupsSection).getByText('fixtures/Backups')).toBeInTheDocument()
  })

  it('keeps Back Up Now label while deleting a saved backup', async () => {
    const archivePath = '/vault-parent/PoutineVault-git-repo-260602-123456.tgz'
    let finishDelete: (value: { ok: true }) => void = () => undefined
    const onDeleteGitArchiveItem = vi.fn(() => new Promise<{ ok: true }>((resolve) => { finishDelete = resolve }))
    renderWithSavedArchive(archivePath, { onDeleteGitArchiveItem })

    const confirm = vi.spyOn(destructiveConfirm, 'confirmDestructiveAction').mockResolvedValue(true)
    fireEvent.click(await screen.findByRole('button', { name: /^delete$/i }))

    await waitFor(() => expect(onDeleteGitArchiveItem).toHaveBeenCalledWith(archivePath))
    expect(confirm).toHaveBeenCalledWith({ title: expect.stringMatching(/^Delete Backup from Jun 2, 2026, 12:34\sPM\?$/u), message: 'This backup file is permanently deleted.', confirmTitle: 'Delete', cancelTitle: 'Cancel' })
    expect(screen.getByRole('button', { name: /^back up now$/i })).toBeEnabled()
    expect(screen.queryByRole('button', { name: /^working…$/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^deleting…$/i })).toBeDisabled()

    finishDelete({ ok: true as const })
    expect(await screen.findByText(/^Deleted Backup from .*\.$/u)).toBeInTheDocument()
  })

  it('does not delete a backup when its dialog is cancelled', async () => {
    const onDeleteGitArchiveItem = vi.fn(async () => ({ ok: true as const }))
    renderWithSavedArchive('/vault-parent/PoutineVault-git-repo-260602-123456.tgz', { onDeleteGitArchiveItem })
    const confirm = vi.spyOn(destructiveConfirm, 'confirmDestructiveAction').mockResolvedValue(false)
    fireEvent.click(await screen.findByRole('button', { name: /^delete$/i }))
    await waitFor(() => expect(confirm).toHaveBeenCalled())
    expect(onDeleteGitArchiveItem).not.toHaveBeenCalled()
  })

  it('keeps Back Up Now enabled while deleting an unpacked backup', async () => {
    const extractPath = '/vault-parent/PoutineVault-git-repo-260602-123456.unpacked'
    let finishDelete: (value: { ok: true }) => void = () => undefined
    const onDeleteGitArchiveItem = vi.fn(() => new Promise<{ ok: true }>((resolve) => { finishDelete = resolve }))
    renderWithUnpackedExtract(extractPath, { onDeleteGitArchiveItem })

    const confirm = vi.spyOn(destructiveConfirm, 'confirmDestructiveAction').mockResolvedValue(true)
    fireEvent.click(await screen.findByRole('button', { name: /^delete$/i }))

    await waitFor(() => expect(onDeleteGitArchiveItem).toHaveBeenCalledWith(extractPath))
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'This unpacked backup folder is permanently deleted.' }))
    expect(screen.getByRole('button', { name: /^back up now$/i })).toBeEnabled()
    expect(screen.getByRole('button', { name: /^deleting…$/i })).toBeDisabled()

    finishDelete({ ok: true as const })
    expect(await screen.findByText(/^Deleted Unpacked backup from .*\.$/u)).toBeInTheDocument()
  })

  it('renders the backup lists from their load phase: loading, then an error with Retry, then empty with Back Up Now (SE6)', async () => {
    let answer: (value: { ok: true; archives: never[]; extracts: never[] }) => void = () => undefined
    let fail: (error: Error) => void = () => undefined
    const onListGitArchives = vi.fn(() => new Promise<{ ok: true; archives: never[]; extracts: never[] }>((resolve, reject) => { answer = resolve; fail = reject }))
    render(<SettingsPanel {...baseProps({ onListGitArchives })} />)
    const backupsSection = screen.getByRole('heading', { name: /^backups$/i }).closest('.settings-section') as HTMLElement

    await waitFor(() => expect(onListGitArchives).toHaveBeenCalledTimes(1))
    expect(within(backupsSection).getAllByText('Loading backups…').length).toBeGreaterThan(0)
    expect(within(backupsSection).queryByText('No saved backups.')).not.toBeInTheDocument()

    await act(async () => { fail(new Error("Couldn't read the backup folder.")) })
    expect(within(backupsSection).getByText("Couldn't read the backup folder.")).toBeInTheDocument()
    expect(within(backupsSection).queryByText('No saved backups.')).not.toBeInTheDocument()
    expect(within(backupsSection).queryByText('Loading backups…')).not.toBeInTheDocument()

    fireEvent.click(within(backupsSection).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(onListGitArchives).toHaveBeenCalledTimes(2))
    await act(async () => { answer({ ok: true as const, archives: [], extracts: [] }) })
    expect(within(backupsSection).getByText('No saved backups.')).toBeInTheDocument()
    expect(within(backupsSection).getByText('No unpacked backups.')).toBeInTheDocument()
    expect(within(backupsSection).getAllByRole('button', { name: 'Back Up Now' })).toHaveLength(1)
  })

  it('keeps backup location and backup list controls in the backups section', async () => {
    const onPickBackupFolder = vi.fn(async () => ({ ok: true as const, path: 'fixtures/Backups', type: 'custom' as const }))
    const onListGitArchives = vi.fn(async () => ({ ok: true as const, archives: [], extracts: [] }))
    render(<SettingsPanel {...baseProps({ onPickBackupFolder, onListGitArchives })} />)

    const backupsSection = screen.getByRole('heading', { name: /^backups$/i }).closest('.settings-section') as HTMLElement
    expect(within(backupsSection).getByRole('button', { name: /^back up now$/i })).toBeInTheDocument()
    await waitFor(() => expect(within(backupsSection).getByRole('button', { name: /^refresh list$/i })).toBeInTheDocument())
    expect(within(backupsSection).getByText(/^backup location$/i)).toBeInTheDocument()
    expect(within(backupsSection).getByRole('group', { name: /^backup location$/i })).toHaveClass('settings-backup-location-card')
    const changeButton = within(backupsSection).getByRole('button', { name: /^change$/i })
    expect(changeButton).toHaveClass('text-button')
    expect(changeButton.querySelector('.text-button-icon svg')).toBeInTheDocument()
    expect(within(backupsSection).getByRole('button', { name: /^reset$/i }).querySelector('.text-button-icon svg')).toBeInTheDocument()
    await waitFor(() => expect(onListGitArchives).toHaveBeenCalledTimes(1))

    fireEvent.click(changeButton)

    await waitFor(() => expect(onPickBackupFolder).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(onListGitArchives).toHaveBeenCalledTimes(2))
    expect(await within(backupsSection).findByText('fixtures/Backups')).toBeInTheDocument()
    expect(within(backupsSection).queryByText(/^custom folder$/i)).not.toBeInTheDocument()
    expect(within(backupsSection).getByRole('button', { name: /^reset$/i })).toBeEnabled()
  })

  it('keeps the Change label while the backup location picker is open', async () => {
    type PickBackupFolderResult = Awaited<ReturnType<NonNullable<SettingsPanelProps['onPickBackupFolder']>>>
    let finishPick: (value: PickBackupFolderResult) => void = () => undefined
    const pickRequest = new Promise<PickBackupFolderResult>((resolve) => { finishPick = resolve })
    const onPickBackupFolder = vi.fn(() => pickRequest)
    render(<SettingsPanel {...baseProps({ onPickBackupFolder })} />)

    const backupsSection = screen.getByRole('heading', { name: /^backups$/i }).closest('.settings-section') as HTMLElement
    const changeButton = within(backupsSection).getByRole('button', { name: /^change$/i })
    fireEvent.click(changeButton)

    await waitFor(() => expect(onPickBackupFolder).toHaveBeenCalledTimes(1))
    expect(within(backupsSection).getByRole('button', { name: /^change$/i })).toBeDisabled()
    expect(within(backupsSection).queryByRole('button', { name: /^choosing/i })).not.toBeInTheDocument()

    finishPick({ ok: true as const, path: 'fixtures/Backups', type: 'custom' })
    await waitFor(() => expect(within(backupsSection).getByRole('button', { name: /^change$/i })).toBeEnabled())
  })

  it('forces Saved Backups refresh even while a previous list request is pending', async () => {
    let resolveInitial: (value: Awaited<ReturnType<SettingsPanelProps['onListGitArchives']>>) => void = () => undefined
    let resolveRefresh: (value: Awaited<ReturnType<SettingsPanelProps['onListGitArchives']>>) => void = () => undefined
    const initialRequest = new Promise<Awaited<ReturnType<SettingsPanelProps['onListGitArchives']>>>((resolve) => { resolveInitial = resolve })
    const refreshRequest = new Promise<Awaited<ReturnType<SettingsPanelProps['onListGitArchives']>>>((resolve) => { resolveRefresh = resolve })
    const onListGitArchives = vi
      .fn()
      .mockReturnValueOnce(initialRequest)
      .mockReturnValueOnce(refreshRequest)

    render(<SettingsPanel {...baseProps({ onListGitArchives })} />)

    await waitFor(() => expect(onListGitArchives).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: /^refresh list$/i }))
    await waitFor(() => expect(onListGitArchives).toHaveBeenCalledTimes(2))

    resolveRefresh({
      ok: true as const,
      archives: [{ name: 'poutine-git-repo-fresh.tgz', path: '/vault-parent/poutine-git-repo-fresh.tgz', updatedAt: '', size: 100 }],
      extracts: [],
    })
    expect(await screen.findByText('Backup poutine-git-repo-fresh')).toBeInTheDocument()

    resolveInitial({
      ok: true as const,
      archives: [{ name: 'poutine-git-repo-stale.tgz', path: '/vault-parent/poutine-git-repo-stale.tgz', updatedAt: '', size: 100 }],
      extracts: [],
    })
    await waitFor(() => expect(screen.queryByText('Backup poutine-git-repo-stale')).not.toBeInTheDocument())
  })

  it('refreshes backups after resetting the custom backup location and omits unpacked count labels', async () => {
    const onListGitArchives = vi.fn(async () => ({
      ok: true as const,
      archives: [],
      extracts: [{
        name: 'poutine-git-repo-260602-123456.unpacked',
        path: '/vault-parent/poutine-git-repo-260602-123456.unpacked',
        updatedAt: '',
        size: 0,
        files: [],
      }],
    }))
    const onGetBackupFolderInfo = vi.fn(async () => ({ path: 'fixtures/Backups', type: 'custom' }))
    const onClearCustomBackupFolder = vi.fn(async () => ({ path: 'fixtures', type: 'default' as const }))
    render(<SettingsPanel {...baseProps({ onListGitArchives, onGetBackupFolderInfo, onClearCustomBackupFolder, onPickBackupFolder: vi.fn() })} />)

    const backupsSection = screen.getByRole('heading', { name: /^backups$/i }).closest('.settings-section') as HTMLElement
    await waitFor(() => expect(onListGitArchives).toHaveBeenCalledTimes(1))
    expect(await within(backupsSection).findByText('fixtures/Backups')).toBeInTheDocument()
    expect(within(backupsSection).queryByText(/^1 unpacked$/i)).not.toBeInTheDocument()

    fireEvent.click(within(backupsSection).getByRole('button', { name: /^reset$/i }))

    await waitFor(() => expect(onClearCustomBackupFolder).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(onListGitArchives).toHaveBeenCalledTimes(2))
    expect(await within(backupsSection).findByText('fixtures')).toBeInTheDocument()
    expect(within(backupsSection).getByRole('button', { name: /^reset$/i })).toBeDisabled()
  })

  it('puts Restart Ollama in Model Manager on Mac and omits it from Recovery Center', () => {
    const onRunCommand = vi.fn()
    render(<SettingsPanel {...baseProps({ onRunCommand })} />)

    const modelSection = screen.getByRole('heading', { name: /^model$/i }).closest('.settings-section') as HTMLElement
    expect(within(modelSection).queryByRole('button', { name: /^refresh$/i })).not.toBeInTheDocument()
    const modelManagerSection = screen.getByRole('heading', { name: /^model manager$/i }).closest('.settings-section') as HTMLElement
    expect(within(modelManagerSection).getByRole('button', { name: /^refresh$/i })).toBeInTheDocument()
    fireEvent.click(within(modelManagerSection).getByRole('button', { name: /^restart ollama$/i }))

    expect(onRunCommand).toHaveBeenCalledWith('sync.restartOllama')
    const recoverySection = screen.getByRole('heading', { name: /^file errors$/i }).closest('.settings-section') as HTMLElement
    expect(within(recoverySection).queryByRole('button', { name: /^restart ollama$/i })).not.toBeInTheDocument()
  })

  it('opens the vault chooser directly on iPhone without showing the path tooltip', () => {
    const onChooseVault = vi.fn()
    render(
      <DeviceClassContext.Provider value="iphone">
        <SettingsPanel {...baseProps({ onChooseVault })} />
      </DeviceClassContext.Provider>,
    )

    const vaultButton = screen.getByRole('button', { name: /open or create vault/i })
    expect(vaultButton).not.toHaveAttribute('data-tooltip')

    fireEvent.click(vaultButton)
    expect(onChooseVault).toHaveBeenCalledTimes(1)
  })

  it('says on-device models are still loading while the catalog is empty and loading', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    setMlxCatalogStatus('loading')
    render(
      <DeviceClassContext.Provider value="iphone">
        <SettingsPanel {...baseProps({ mlxModels: [] })} />
      </DeviceClassContext.Provider>,
    )

    expect(screen.getByText(mlxCatalogLoadingMessage)).toBeInTheDocument()
    expect(screen.queryByText(mlxUnavailableOnDeviceMessage)).not.toBeInTheDocument()
  })

  it('re-renders the on-device models sentence when the catalog status changes after mount', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    setMlxCatalogStatus('loading')
    render(
      <DeviceClassContext.Provider value="iphone">
        <SettingsPanel {...baseProps({ mlxModels: [] })} />
      </DeviceClassContext.Provider>,
    )
    expect(screen.getByText(mlxCatalogLoadingMessage)).toBeInTheDocument()
    act(() => setMlxCatalogStatus('unavailable'))
    expect(screen.getByText(mlxUnavailableOnDeviceMessage)).toBeInTheDocument()
    expect(screen.queryByText(mlxCatalogLoadingMessage)).not.toBeInTheDocument()
  })

  it('shows the unavailable sentence after the catalog status is unavailable', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    setMlxCatalogStatus('unavailable')
    render(
      <DeviceClassContext.Provider value="iphone">
        <SettingsPanel {...baseProps({ mlxModels: [] })} />
      </DeviceClassContext.Provider>,
    )

    expect(screen.getByText(mlxUnavailableOnDeviceMessage)).toBeInTheDocument()
    expect(screen.queryByText(mlxCatalogLoadingMessage)).not.toBeInTheDocument()
  })

  it('shows a download rejection on the model row', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    render(
      <DeviceClassContext.Provider value="iphone">
        <SettingsPanel {...baseProps({
          mlxModels: [
            { id: 'mlx-community/Qwen3-4B-4bit', displayName: 'Qwen3 4B', state: 'error', statusDetail: 'disk full' },
            { id: 'mlx-community/Qwen3.5-2B-4bit', displayName: 'Qwen3 2B', state: 'notInstalled', statusDetail: 'network down' },
          ],
        })} />
      </DeviceClassContext.Provider>,
    )

    const modelRow = screen.getByText('Qwen3 4B').closest('.mlx-model-row') as HTMLElement
    expect(within(modelRow).getByRole('alert')).toHaveTextContent('disk full')
    const keptRow = screen.getByText('Qwen3 2B').closest('.mlx-model-row') as HTMLElement
    expect(within(keptRow).getByRole('alert')).toHaveTextContent('network down')
  })

  it('shows mobile MLX model download status under the model name', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    render(
      <DeviceClassContext.Provider value="iphone">
        <SettingsPanel {...baseProps({
          mlxModels: [
            { id: 'mlx-community/Qwen3-4B-4bit', displayName: 'Qwen3 4B', state: 'notInstalled' },
          ],
        })} />
      </DeviceClassContext.Provider>,
    )

    expect(screen.getByRole('heading', { name: /^components$/i })).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /^model$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^model$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /^on-device models$/i })).not.toBeInTheDocument()
    expect(screen.queryByText(/Download MLX models/i)).not.toBeInTheDocument()
    const modelRow = screen.getByText('Qwen3 4B').closest('.mlx-model-row') as HTMLElement
    // Download state is conveyed by the action buttons, not a "Not downloaded" label.
    expect(within(modelRow).queryByText('Not downloaded')).not.toBeInTheDocument()
    expect(modelRow.querySelector('.mlx-model-state-text')).toBeNull()
    expect(within(modelRow).queryByRole('alert')).not.toBeInTheDocument()
    expect(modelRow.querySelector('.mlx-model-state-badge')).toBeNull()
    expect(within(modelRow).getByRole('button', { name: /^download$/i })).toBeInTheDocument()
    expect(within(modelRow).queryByRole('button', { name: /^use$/i })).not.toBeInTheDocument()
  })

  it('shows size, RAM estimate and licence on mobile MLX rows', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    render(
      <DeviceClassContext.Provider value="iphone">
        <SettingsPanel {...baseProps({
          mlxModels: [{ id: 'mlx-community/Qwen3-4B-4bit', displayName: 'Qwen3 4B', state: 'notInstalled' }],
        })} />
      </DeviceClassContext.Provider>,
    )
    const modelRow = screen.getByText('Qwen3 4B').closest('.mlx-model-row') as HTMLElement
    expect(within(modelRow).getByText(/≈2\.3 GB download · ≈\d\.\d GB RAM · Apache-2\.0/)).toBeInTheDocument()
  })

  it('shows the On-device models section on desktop', () => {
    render(<SettingsPanel {...baseProps()} />)
    expect(screen.getByRole('heading', { name: /^on-device models$/i })).toBeInTheDocument()
  })

  it('uses a per-row Use button for downloaded mobile MLX models', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const onSelectModel = vi.fn()
    render(
      <DeviceClassContext.Provider value="iphone">
        <SettingsPanel {...baseProps({
          mlxModels: [
            { id: 'mlx-community/Llama-3.2-1B-Instruct-4bit-extra-long-name', displayName: 'Llama-3.2-1B-Instruct-4bit-extra-long-name', state: 'installed' },
          ],
          onSelectModel,
        })} />
      </DeviceClassContext.Provider>,
    )

    const modelRow = screen.getByText('Llama-3.2-1B-Instruct-4bit-extra-long-name').closest('.mlx-model-row') as HTMLElement
    // No "Downloaded" label — the Use/Delete buttons convey the downloaded state.
    expect(within(modelRow).queryByText('Downloaded')).not.toBeInTheDocument()
    const useButton = within(modelRow).getByRole('button', { name: /^use$/i })
    expect(useButton).toBeEnabled()
    expect(within(modelRow).getByRole('button', { name: /^delete$/i }).querySelector('.text-button-icon')).not.toBeNull()
    fireEvent.click(useButton)
    expect(onSelectModel).toHaveBeenCalledWith({
      provider: 'mlx',
      model: 'mlx-community/Llama-3.2-1B-Instruct-4bit-extra-long-name',
    })
  })

  it('confirms once, naming a model in use, before deleting a mobile MLX model', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const confirm = vi.spyOn(destructiveConfirm, 'confirmDestructiveAction').mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    confirm.mockClear()
    const onDeleteMlx = vi.fn()
    render(
      <DeviceClassContext.Provider value="iphone">
        <SettingsPanel {...baseProps({
          selectedModel: { provider: 'mlx', model: 'mlx-community/Llama-3.2-1B-Instruct-4bit' },
          mlxModels: [
            { id: 'mlx-community/Llama-3.2-1B-Instruct-4bit', displayName: 'Llama-3.2-1B-Instruct-4bit', state: 'installed' },
          ],
          onDeleteMlx,
        })} />
      </DeviceClassContext.Provider>,
    )

    const modelRow = screen.getByText('Llama-3.2-1B-Instruct-4bit').closest('.mlx-model-row') as HTMLElement
    const deleteButton = within(modelRow).getByRole('button', { name: /^delete$/i })

    fireEvent.click(deleteButton)
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    expect(confirm.mock.calls[0]?.[0].message).toMatch(/in use/)
    expect(onDeleteMlx).not.toHaveBeenCalled()

    fireEvent.click(deleteButton)
    await waitFor(() => expect(onDeleteMlx).toHaveBeenCalledWith('mlx-community/Llama-3.2-1B-Instruct-4bit'))
    confirm.mockRestore()
  })

  it('shows a Used label instead of a Use button for the selected mobile MLX model', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    render(
      <DeviceClassContext.Provider value="iphone">
        <SettingsPanel {...baseProps({
          selectedModel: { provider: 'mlx', model: 'mlx-community/Llama-3.2-1B-Instruct-4bit' },
          mlxModels: [
            { id: 'mlx-community/Llama-3.2-1B-Instruct-4bit', displayName: 'Llama-3.2-1B-Instruct-4bit', state: 'installed' },
          ],
        })} />
      </DeviceClassContext.Provider>,
    )

    const modelRow = screen.getByText('Llama-3.2-1B-Instruct-4bit').closest('.mlx-model-row') as HTMLElement
    const modelInfo = modelRow.querySelector('.mlx-model-info') as HTMLElement
    const modelActions = modelRow.querySelector('.mlx-model-actions') as HTMLElement
    expect(within(modelInfo).getByText('Used')).toHaveClass('mlx-model-used-label')
    expect(within(modelActions).queryByText('Used')).not.toBeInTheDocument()
    expect(within(modelRow).queryByRole('button', { name: /^use$/i })).not.toBeInTheDocument()
  })

  it('omits the status label under the current model chooser', () => {
    render(
      <SettingsPanel {...baseProps({
        modelAvailability: () => ({
          kind: 'loaded',
          label: 'Loaded',
          detail: 'qwen3.6:27b is installed and currently loaded in Ollama.',
        }),
      })} />,
    )

    expect(screen.queryByText('Loaded · qwen3.6:27b is installed and currently loaded in Ollama.')).not.toBeInTheDocument()
    expect(document.querySelector('.model-inventory-status')).toBeNull()
  })

  it('labels font scaling as text size and resets to the platform default adjustment', () => {
    const onSelectFontScalePercent = vi.fn()
    render(<SettingsPanel {...baseProps({ fontScalePercent: 12, onSelectFontScalePercent })} />)

    expect(screen.getByRole('heading', { name: /^text size offset %$/i })).toBeInTheDocument()
    expect(screen.queryByText(/^Ruler$/)).not.toBeInTheDocument()
    expect(screen.getByRole('slider', { name: /^text size adjustment$/i })).toHaveAttribute('min', '-30')
    expect(screen.getByRole('slider', { name: /^text size adjustment$/i })).toHaveAttribute('max', '50')
    const numberInput = screen.getByRole('textbox', { name: /^text size offset percent$/i })
    expect(numberInput).toHaveValue('12')
    expect(numberInput).toHaveAttribute('type', 'text')
    expect(numberInput).toHaveAttribute('inputmode', 'numeric')
    expect(numberInput).toHaveAttribute('pattern', '-?[0-9]*')
    expect(numberInput).toHaveAttribute('size', '4')
    expect(screen.queryByText('+12%')).not.toBeInTheDocument()

    // ST7: "-" is kept while typing and a negative offset is taken.
    fireEvent.change(numberInput, { target: { value: '-' } })
    expect(numberInput).toHaveValue('-')
    expect(onSelectFontScalePercent).not.toHaveBeenCalled()
    fireEvent.change(numberInput, { target: { value: '-12' } })
    expect(onSelectFontScalePercent).toHaveBeenLastCalledWith(-12)

    fireEvent.click(screen.getByRole('button', { name: /^reset$/i }))
    expect(onSelectFontScalePercent).toHaveBeenCalledWith(0)
  })

  it('labels speech-to-text backend and language settings directly', () => {
    render(<SettingsPanel {...baseProps()} />)

    expect(screen.getByRole('heading', { name: /^speech to text backend$/i })).toBeInTheDocument()
    expect(screen.getByRole('radiogroup', { name: /^speech to text backend$/i })).toBeInTheDocument()
    expect(Array.from(document.querySelectorAll('.settings-section p')).some((item) => item.textContent?.trim().toLowerCase() === 'speech to text backend')).toBe(false)
    expect(screen.getByRole('heading', { name: /^speech to text language$/i })).toBeInTheDocument()
    expect(screen.getByRole('radiogroup', { name: /^speech to text language$/i })).toBeInTheDocument()
  })

  it('shows Apple Speech in desktop transcript backend settings', () => {
    render(<SettingsPanel {...baseProps()} />)

    expect(screen.getByRole('radio', { name: /^Apple Speech$/i })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /^Distil-Whisper$/i })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /^NVIDIA Canary$/i })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /^IBM Granite Speech$/i })).toBeInTheDocument()
  })

  it('shows Apple Speech in mobile transcript backend settings', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    render(
      <DeviceClassContext.Provider value="iphone">
        <SettingsPanel {...baseProps({ transcriptBackend: 'apple-speech' })} />
      </DeviceClassContext.Provider>,
    )

    expect(screen.getByRole('radio', { name: /^Apple Speech$/i })).toBeChecked()
    expect(screen.queryByRole('radio', { name: /whisper\.cpp/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: /MLX Whisper/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: /Distil-Whisper/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: /NVIDIA Canary/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: /IBM Granite Speech/i })).not.toBeInTheDocument()
  })

  it('shows and updates the Apple Speech on-device option', () => {
    const onTranscriptOnDeviceOnlyChange = vi.fn()
    render(<SettingsPanel {...baseProps({ transcriptBackend: 'apple-speech', onTranscriptOnDeviceOnlyChange })} />)

    const checkbox = screen.getByRole('checkbox', { name: /keep apple speech on device/i })
    expect(checkbox).toBeEnabled()

    fireEvent.click(checkbox)

    expect(onTranscriptOnDeviceOnlyChange).toHaveBeenCalledWith(true)
  })

  it('disables the on-device option for non-Apple transcript backends', () => {
    render(<SettingsPanel {...baseProps({ transcriptBackend: 'whisper-cpp' })} />)

    expect(screen.getByRole('checkbox', { name: /keep apple speech on device/i })).toBeDisabled()
  })

  it('hides Apple and MLX transcript engines on Windows and drops the Homebrew sentence', () => {
    render(
      <DeviceClassContext.Provider value="windows">
        <SettingsPanel {...baseProps({ transcriptBackend: 'whisper-cpp' })} />
      </DeviceClassContext.Provider>,
    )

    expect(screen.queryByRole('radio', { name: /^Apple Speech$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: /^Distil-Whisper$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: /^NVIDIA Canary$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: /^IBM Granite Speech$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: /MLX Whisper/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /keep apple speech on device/i })).not.toBeInTheDocument()
    const transcript = screen.getByRole('heading', { name: /^speech to text backend$/i }).closest('.settings-section') as HTMLElement
    expect(within(transcript).getByText(/this device/i)).toBeInTheDocument()
    expect(within(transcript).queryByText(/homebrew/i)).not.toBeInTheDocument()
    expect(within(transcript).queryByText(/brew install/i)).not.toBeInTheDocument()
  })

  it('shows a Windows backup folder with backslashes', async () => {
    const onGetBackupFolderInfo = vi.fn(async () => ({ path: 'C:/Users/example/Backups', type: 'custom' as const }))
    render(
      <DeviceClassContext.Provider value="windows">
        <SettingsPanel {...baseProps({ onGetBackupFolderInfo, onPickBackupFolder: vi.fn() })} />
      </DeviceClassContext.Provider>,
    )

    const backupsSection = screen.getByRole('heading', { name: /^backups$/i }).closest('.settings-section') as HTMLElement
    expect(await within(backupsSection).findByText('C:\\Users\\example\\Backups')).toBeInTheDocument()
  })
  it('shows the device encryption posture and opens FileVault settings when off', async () => {
    const onOpenFileVaultSettings = vi.fn(async () => ({ ok: true as const }))
    const onGetSecurityPosture = vi.fn(async () => ({
      ok: true as const,
      platform: 'darwin',
      fileVault: 'off' as const,
      fileVaultDetail: 'FileVault is Off.',
      vaultPath: 'fixtures/poutine',
      vaultVolume: { known: true, encrypted: false, internal: false, volumeName: 'BackupDrive' },
    }))
    render(<SettingsPanel {...baseProps({ onGetSecurityPosture, onOpenFileVaultSettings })} />)

    expect(await screen.findByText(/filevault is off/i)).toBeInTheDocument()
    expect(screen.getByText(/unencrypted external volume/i)).toHaveTextContent('BackupDrive')
    fireEvent.click(screen.getByRole('button', { name: /open filevault settings/i }))
    await waitFor(() => expect(onOpenFileVaultSettings).toHaveBeenCalledTimes(1))
  })

  it('reports an encrypted-at-rest vault when FileVault is on', async () => {
    const onGetSecurityPosture = vi.fn(async () => ({
      ok: true as const,
      platform: 'darwin',
      fileVault: 'on' as const,
      fileVaultDetail: 'FileVault is On.',
      vaultPath: 'fixtures/poutine',
      vaultVolume: { known: true, encrypted: true, internal: true, volumeName: 'Data' },
    }))
    render(<SettingsPanel {...baseProps({ onGetSecurityPosture })} />)

    expect(await screen.findByText(/filevault is on/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /open filevault settings/i })).not.toBeInTheDocument()
  })

  it('names BitLocker and Windows Hello on Windows and does not offer FileVault settings', async () => {
    const onOpenFileVaultSettings = vi.fn(async () => ({ ok: false as const, reason: 'unsupported-platform' as const }))
    const onGetSecurityPosture = vi.fn(async () => ({
      ok: true as const,
      platform: 'win32',
      fileVault: 'off' as const,
      fileVaultDetail: 'Protection Off',
      vaultPath: 'C:/Users/example/Documents/Poutine',
      vaultVolume: { known: true, encrypted: false, internal: true },
    }))
    render(
      <DeviceClassContext.Provider value="windows">
        <SettingsPanel {...baseProps({
          onGetSecurityPosture,
          onOpenFileVaultSettings,
          lockEnabled: false,
          onLockEnabledChange: vi.fn(),
        })} />
      </DeviceClassContext.Provider>,
    )
    expect(await screen.findByText(/bitlocker is off/i)).toBeInTheDocument()
    expect(screen.getByText('Windows Hello or a password will be used to unlock.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /open filevault settings/i })).not.toBeInTheDocument()
    expect(screen.queryByText(/touch id/i)).not.toBeInTheDocument()
  })

  it('asks for the password before unpacking an encrypted backup', async () => {
    const archivePath = '/vault-parent/PoutineVault-git-repo-260602-123456.tgz.enc'
    const onExtractGitArchive = vi.fn(async () => ({ ok: true as const, path: '/vault-parent/PoutineVault-git-repo-260602-123456.unpacked' }))
    const onListGitArchives = vi.fn(async () => ({
      ok: true as const,
      archives: [{ name: 'PoutineVault-git-repo-260602-123456.tgz.enc', path: archivePath, updatedAt: '', size: 100, encrypted: true }],
      extracts: [],
    }))
    render(<SettingsPanel {...baseProps({ onListGitArchives, onExtractGitArchive })} />)

    expect(await screen.findByText(/password protected/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^unpack$/i }))
    expect(onExtractGitArchive).not.toHaveBeenCalled()

    const passwordInput = await screen.findByLabelText(/password for backup from/i)
    fireEvent.change(passwordInput, { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: /^unpack$/i }))
    await waitFor(() => expect(onExtractGitArchive).toHaveBeenCalledWith(archivePath, { password: 'secret' }))
  })

  it('passes the optional backup password to archive creation', async () => {
    const onCreateGitArchive = vi.fn(async () => ({ ok: true as const, path: '/vault-parent/PoutineVault-git-repo-260602-123456.tgz.enc' }))
    render(<SettingsPanel {...baseProps({ onCreateGitArchive })} />)

    fireEvent.change(screen.getByLabelText(/backup password \(optional\)/i), { target: { value: 'hunter2' } })
    fireEvent.click(screen.getByRole('button', { name: /^back up now$/i }))
    await waitFor(() => expect(onCreateGitArchive).toHaveBeenCalledWith({ password: 'hunter2' }))
  })
})

describe('SettingsPanel › Vault sections, file problems and notices (CW9, FR60, SY9, ST3)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    resetAppNoticesForTest()
  })

  it('puts each section\'s save error under its field and its own saved line beside it', () => {
    render(<SettingsPanel {...baseProps({ settingsSectionStatuses: {
      systemPrompt: { kind: 'error', message: 'The system prompt could not be saved.' },
      extractor: { kind: 'saved', message: 'Task extractor saved.' },
    } })} />)
    const prompt = screen.getByRole('textbox', { name: 'System Prompt' })
    expect(prompt).toHaveAttribute('aria-invalid', 'true')
    expect(document.getElementById(prompt.getAttribute('aria-describedby') ?? '')).toHaveTextContent('The system prompt could not be saved.')
    expect(screen.getByText('Task extractor saved.')).toBeInTheDocument()
    expect(screen.queryByText('Saved')).not.toBeInTheDocument()
  })

  it('disables the fields of a settings.yaml that could not be read and offers Open file and Reload', () => {
    const onOpenVaultFile = vi.fn()
    const onRunCommand = vi.fn()
    const problem = { path: '/vault/settings/settings.yaml', message: 'settings.yaml has a wrong value for vaultId: it must be a non-empty id.' }
    render(<SettingsPanel {...baseProps({ vaultConfigFileErrors: [problem], onOpenVaultFile, onRunCommand })} />)
    expect(screen.getByRole('textbox', { name: 'System Prompt' })).toBeDisabled()
    const alert = screen.getAllByRole('alert').find((element) => element.textContent?.includes(problem.message))
    if (!alert) throw new Error('expected the settings file problem')
    fireEvent.click(within(alert).getByRole('button', { name: 'Open file' }))
    expect(onOpenVaultFile).toHaveBeenCalledWith('settings.yaml', problem.path)
    // Reload reads the config files again (the vault boot owns it), not a full reindex.
    const reloads: unknown[] = []
    const onReload = (event: Event) => reloads.push((event as CustomEvent).detail)
    window.addEventListener(vaultConfigReloadRequestedEvent, onReload)
    fireEvent.click(within(alert).getByRole('button', { name: 'Reload' }))
    window.removeEventListener(vaultConfigReloadRequestedEvent, onReload)
    expect(reloads).toEqual([{ vaultPath: baseProps().vaultPath }])
    expect(onRunCommand).not.toHaveBeenCalled()
  })

  it('offers the backup password on iPhone and iPad too, and makes the backup with it (SY9)', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const onCreateGitArchive = vi.fn(async (_options?: { password?: string }) => ({ ok: true as const, path: 'fixtures/poutine-260602-123456.tgz.enc' }))
    render(<SettingsPanel {...baseProps({ onCreateGitArchive })} />)
    fireEvent.change(screen.getByLabelText('Backup password (optional)'), { target: { value: 'hunter22' } })
    fireEvent.click(screen.getByRole('button', { name: /^back up now$/i }))
    expect(onCreateGitArchive).toHaveBeenCalledWith({ password: 'hunter22' })
    expect(await screen.findByText('Backup saved in fixtures.')).toBeInTheDocument()
  })

  it('lists a vault file error from the notice owner, with the path and the message', () => {
    act(() => { publishAppNotice(vaultFileErrorNotice({ path: 'notes/hello.md', message: 'disk full' })) })
    render(<SettingsPanel {...baseProps()} />)
    expect(screen.getByText(/notes\/hello.md\s+disk full/u)).toBeInTheDocument()
    expect(screen.queryByText('hello.md')).not.toBeInTheDocument()
  })

  it('shows the settings recovery notice as a banner once, with its ref; dismissing it clears the tray too', () => {
    const notice = appSettingsRecoveryNotice({ state: 'recovered_from_previous', file: 'settings.json', keptAs: 'settings.json.unreadable-x' })
    if (!notice) throw new Error('expected a notice')
    act(() => { publishAppNotice(notice) })
    function Tray() {
      return <output data-testid="tray-count">{useAppNotices().length}</output>
    }
    render(<><SettingsPanel {...baseProps()} /><Tray /></>)
    expect(screen.getByText(/Settings were restored from the previous copy because settings.json was damaged/u)).toBeInTheDocument()
    expect(screen.getByText(/^Ref /u)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }))
    expect(screen.queryByText(/Settings were restored/u)).not.toBeInTheDocument()
    expect(screen.getByTestId('tray-count')).toHaveTextContent('0')
  })
})

describe('Settings placeholders fit a narrow panel', () => {
  // A placeholder cannot wrap, so a long one is clipped in a narrow panel (SETTINGS-CLIPPED). A field
  // that needs words beyond a short placeholder gets a visible label or hint beside it instead.
  const maxPlaceholderLength = 36
  const settingsSources = [
    'ApiKeysSettings', 'BackgroundSyncSettings', 'ComponentSourcesSettings', 'PeopleDirectorySettings',
    'RemoteSyncSettings', 'RunMcpServersSettings', 'settings/BackupsSettings', 'TrackerMirrorSettings',
  ]

  it.each(settingsSources)('%s keeps every literal placeholder short', (name) => {
    const source = readFileSync(resolve(__dirname, `${name}.tsx`), 'utf8')
    // Every quoted string inside a placeholder attribute: `placeholder="x"` or `placeholder={a ? 'x' : 'y'}`.
    const placeholders = [...source.matchAll(/placeholder=(?:"([^"]*)"|\{([^}]*)\})/gu)].flatMap((match) =>
      match[1] === undefined ? [...(match[2] ?? '').matchAll(/(["'`])([^"'`]+)\1/gu)].map((part) => part[2] ?? '') : [match[1]],
    )
    expect(placeholders.length).toBeGreaterThan(0)
    expect(placeholders.filter((text) => text.length > maxPlaceholderLength)).toEqual([])
  })
})
