// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { okObjectMutationReport } from '../../test/objectMutationReportFixtures'
import { resetReinstallKeysPromptForTest } from '../../app/reinstallKeysPrompt'

// Behaviour of the first-run "Add Yourself" form: the current user is saved device-locally
// (keyed by vault id) and the synced settings file is never written.
const mocks = vi.hoisted(() => ({
  saveCurrentUserForVault: vi.fn(async () => {}),
  saveVaultSettings: vi.fn(async () => ({ path: 'settings.toml', content: '' })),
  saveObjectMutation: vi.fn(),
  setVaultSettings: vi.fn(),
  showAppError: vi.fn(),
  setCurrentUserDraft: vi.fn(),
}))

const readModelAnswers = vi.hoisted(() => ({ status: 'success' as 'success' | 'error' | 'loading' }))

vi.mock(import('../../services/vaultIdentityService'), async (importOriginal) => ({ ...(await importOriginal()), saveCurrentUserForVault: mocks.saveCurrentUserForVault }))
vi.mock(import('../../services/vaultSettingsWrite'), async (importOriginal) => ({ ...(await importOriginal()), saveVaultSettings: mocks.saveVaultSettings }))
vi.mock('../../app/contexts/SessionContextHooks', () => ({ useSession: () => ({ setCurrentUserDraft: mocks.setCurrentUserDraft }) }))
vi.mock('../../app/contexts/VaultRecordsHooks', () => ({ useVaultRecords: () => ({ records: { person: [] } }) }))
vi.mock('../../app/contexts/RecordActionsContextHooks', () => ({ useRecordActions: () => ({ saveObjectMutation: mocks.saveObjectMutation }) }))
vi.mock('../../app/contexts/VaultSettingsContextHooks', () => ({
  useVaultSettings: () => ({
    vaultPath: '/vaults/home',
    vaultSettings: { vaultId: 'vault_home', systemPrompt: '', currentUserId: '' },
    setVaultSettings: mocks.setVaultSettings,
    workspaceReady: true,
    showAppError: mocks.showAppError,
  }),
}))
vi.mock('../../app/readModel/hooks', () => ({
  useReadModelView: () => ({ state: () => ({ status: readModelAnswers.status, data: undefined, error: readModelAnswers.status === 'error' ? new Error('index') : undefined }) }),
}))

import { initPlatformApi } from '../../platform/platformApi'
import { testPlatformApi } from '../../test/testPlatformApi'
import * as notices from '../../app/appNoticeStore'
import { WelcomePanel } from './WelcomePanel'
import { DeviceClassContext } from '../../app/deviceClassContext'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  readModelAnswers.status = 'success'
  resetReinstallKeysPromptForTest()
  initPlatformApi(null as never)
})

const welcomeDeps = (overrides: Partial<{ onRebuildIndex: () => Promise<void> | void; reindexPhase: string; indexError: string }> = {}) => ({
  availableModelCount: 1,
  selectedModelLabel: 'm',
  onChooseVault: vi.fn(),
  onRebuildIndex: overrides.onRebuildIndex ?? vi.fn(),
  onRefreshModels: vi.fn(),
  reindexPhase: overrides.reindexPhase,
  indexError: overrides.indexError,
})

describe('WelcomePanel Add Yourself', () => {
  it('clears the search index row after Rebuild once the index answers, and shows a failed rebuild error', async () => {
    initPlatformApi(testPlatformApi({
      gitPrerequisite: vi.fn(async () => ({ available: true })),
      gitHistory: vi.fn(async () => ({ ok: true as const, entries: [], hasMore: false })),
    }))
    readModelAnswers.status = 'error'
    const onRebuildIndex = vi.fn(async () => {
      readModelAnswers.status = 'success'
    })
    const { rerender } = render(<WelcomePanel deps={welcomeDeps({ onRebuildIndex })} />)
    expect(screen.getByText('Rebuild the search index before relying on search and linked-object views.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }))
    await waitFor(() => expect(onRebuildIndex).toHaveBeenCalledTimes(1))
    rerender(<WelcomePanel deps={welcomeDeps({ onRebuildIndex })} />)
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'First-Run Setup' })).not.toBeInTheDocument())
    expect(screen.queryByText('Search index')).not.toBeInTheDocument()

    readModelAnswers.status = 'error'
    rerender(<WelcomePanel deps={welcomeDeps({ onRebuildIndex, reindexPhase: 'error', indexError: 'the disk is full' })} />)
    expect(screen.getByText('the disk is full')).toBeInTheDocument()
    expect(screen.queryByText('Rebuild the search index before relying on search and linked-object views.')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rebuild' })).toBeInTheDocument()
  })

  it('saves the person, then the current user device-locally, and never writes the synced settings file', async () => {
    mocks.saveObjectMutation.mockResolvedValue(okObjectMutationReport())
    render(<WelcomePanel deps={{ availableModelCount: 1, selectedModelLabel: 'm', onChooseVault: vi.fn(), onRebuildIndex: vi.fn(), onRefreshModels: vi.fn() }} />)

    fireEvent.change(screen.getByLabelText('First'), { target: { value: 'Alex' } })
    fireEvent.change(screen.getByLabelText('Last'), { target: { value: 'Example' } })
    fireEvent.click(screen.getByRole('button', { name: /Add/u }))

    await waitFor(() => expect(mocks.saveCurrentUserForVault).toHaveBeenCalledTimes(1))
    expect(mocks.saveObjectMutation).toHaveBeenCalledTimes(1)
    const [vaultId, personId] = mocks.saveCurrentUserForVault.mock.calls[0] as unknown as [string, string]
    expect(vaultId).toBe('vault_home')
    expect(personId).toMatch(/^person_/u)
    await waitFor(() => expect(mocks.setVaultSettings).toHaveBeenCalledWith({ vaultId: 'vault_home', systemPrompt: '', currentUserId: personId }))
    expect(mocks.setCurrentUserDraft).toHaveBeenCalledWith('Alex Example')
    expect(mocks.saveVaultSettings).not.toHaveBeenCalled()
  })

  it('reports a failed Command Line Tools install and keeps the check', async () => {
    const installCommandLineTools = vi.fn(async () => { throw new Error('installer failed') })
    initPlatformApi(testPlatformApi({
      gitPrerequisite: vi.fn(async () => ({ available: false })),
      installCommandLineTools,
    }))
    const reported = vi.spyOn(notices, 'reportUiPromiseFailure').mockImplementation(() => undefined as never)
    const deps = { availableModelCount: 1, selectedModelLabel: 'm', onChooseVault: vi.fn(), onRebuildIndex: vi.fn(), onRefreshModels: vi.fn() }
    render(<WelcomePanel deps={deps} />)
    const button = await screen.findByRole('button', { name: 'Install Command Line Tools' })
    fireEvent.click(button)
    await waitFor(() => expect(reported).toHaveBeenCalledWith(expect.any(Error)))
    expect(installCommandLineTools).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Install Command Line Tools' })).toBeInTheDocument()
    expect(screen.getByText('Version history needs Git')).toBeInTheDocument()
  })

  it('shows leftover provider keys to keep or remove on a reinstall', async () => {
    initPlatformApi(testPlatformApi({
      reinstallProviderKeys: vi.fn(async () => ({ prompt: true, accounts: ['apiKey_anthropic'] })),
    }))
    render(<WelcomePanel deps={{ availableModelCount: 1, selectedModelLabel: 'm', onChooseVault: vi.fn(), onRebuildIndex: vi.fn(), onRefreshModels: vi.fn() }} />)
    expect(await screen.findByRole('button', { name: 'Keep' })).toBeInTheDocument()
    expect(screen.getByText('Anthropic')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Add Yourself' })).toBeInTheDocument()
  })

  it('checks the phone vault container with the root directory alone, never the whole-vault listing', async () => {
    const listDirectory = vi.fn(async () => [])
    const listFiles = vi.fn(async () => { throw new Error('the whole-vault listing must not be called') })
    initPlatformApi(testPlatformApi({ listDirectory, listFiles }))
    render(<DeviceClassContext.Provider value="iphone"><WelcomePanel deps={{ availableModelCount: 1, selectedModelLabel: 'm', onChooseVault: vi.fn(), onRebuildIndex: vi.fn(), onRefreshModels: vi.fn() }} /></DeviceClassContext.Provider>)
    await waitFor(() => expect(listDirectory).toHaveBeenCalledWith('/vaults/home', ''))
    expect(listFiles).not.toHaveBeenCalled()
  })
})
