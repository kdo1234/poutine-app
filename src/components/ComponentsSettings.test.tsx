import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeviceClassContext } from '../app/deviceClassContext'
import { componentRowElementId, openComponentRows } from '../app/componentRowLinks'
import { confirmDestructiveAction } from '../platform/confirmDestructive'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { componentSourceTokenSavedText, type ComponentRow, type ComponentSourcesStatus, type ComponentsPaneStatus } from '../platform/componentPlatformTypes'
import { ComponentsSettings } from './ComponentsSettings'
import { testPlatformApi } from '../test/testPlatformApi'
import { at } from '../test/at';

vi.mock('../platform/confirmDestructive', () => ({ confirmDestructiveAction: vi.fn() }))
const confirmMock = vi.mocked(confirmDestructiveAction)

const none = { install: false, update: false, remove: false, cancel: false, verify: false, showInFinder: false, checkAgain: false }
const revision = 'a'.repeat(40)

function row(overrides: Partial<ComponentRow> & Pick<ComponentRow, 'id' | 'label'>): ComponentRow {
  return { group: 'weights', purpose: `${overrides.label} purpose`, kind: 'managed', state: { state: 'not-installed' }, source: 'Default', queued: false, actions: none, ...overrides }
}

const rows: ComponentRow[] = [
  row({ id: 'python-runtime', label: 'Python runtime', group: 'runtimes', downloadBytes: 70_000_000, pinnedVersion: 'cpython-3.13.15-arm64-abc', actions: { ...none, install: true } }),
  row({ id: 'mlx-lm', label: 'MLX chat (mlx-lm)', group: 'runtimes', state: { state: 'unavailable-on-this-mac', reason: 'needs Apple silicon' }, actions: none }),
  row({ id: 'ggml-base-en', label: 'whisper.cpp base.en', downloadBytes: 148_000_000, diskBytes: 148_500_000, installedVersion: revision, pinnedVersion: revision, state: { state: 'installed', version: revision }, source: 'acme.jfrog.io', actions: { ...none, verify: true, remove: true, showInFinder: true } }),
  row({ id: 'ggml-distil-large-v3', label: 'Distil-Whisper ggml', downloadBytes: 1_500_000_000, installedVersion: 'b'.repeat(40), pinnedVersion: revision, state: { state: 'update-available', installedVersion: 'b'.repeat(40), pinnedVersion: revision }, actions: { ...none, update: true, remove: true } }),
  row({ id: 'ffmpeg', label: 'ffmpeg', group: 'external', kind: 'external', state: { state: 'not-installed' }, source: 'Installed by you', howToInstall: 'Run `brew install ffmpeg`.', actions: { ...none, checkAgain: true } }),
  row({ id: 'ollama-app', label: 'Ollama', group: 'external', kind: 'external', state: { state: 'external', version: 'ollama version 0.34.4', path: '/Applications/Ollama.app/Contents/Resources/ollama' }, installedVersion: 'ollama version 0.34.4', path: '/Applications/Ollama.app/Contents/Resources/ollama', source: 'Installed by you', actions: { ...none, checkAgain: true, showInFinder: true } }),
  row({ id: 'apple-speech', label: 'Apple Speech', group: 'system', kind: 'system', state: { state: 'system' }, source: 'macOS' }),
]

const checkedAt = '2026-10-24T10:42:00.000Z'
const mainStatus = { running: { mlx: { state: 'stopped' as const, reason: 'starts with the first MLX chat', checkedAt }, lan: { state: 'running' as const, checkedAt } }, checkedAt }

const sources: ComponentSourcesStatus = {
  rows: [
    { ecosystem: 'huggingface', label: 'Hugging Face', usedBy: 'Weights.', defaultUrl: 'https://huggingface.co', url: null, token: { saved: false }, testArtifact: 'org/model/config.json (35 B)' },
  ],
  ollamaModels: "Ollama models: Ollama has no download-source setting of its own. They download from Ollama's registry.",
}

function installPlatform(initial: ComponentsPaneStatus = { rows, freeBytes: 50_000_000_000, queue: { waiting: [] }, ...mainStatus }) {
  const listeners = new Set<() => void>()
  let status = initial
  const api: PlatformApi = testPlatformApi({
    componentsPaneStatus: vi.fn(async () => status),
    componentsInstall: vi.fn(async () => ({ ok: true as const })),
    componentsCancel: vi.fn(async () => undefined),
    componentsCancelAll: vi.fn(async () => undefined),
    componentsRemove: vi.fn(async () => ({ ok: true as const })),
    componentsVerify: vi.fn(async () => ({ ok: true as const })),
    componentsCheckAgain: vi.fn(async () => undefined),
    componentsShowInFinder: vi.fn(async () => ({ ok: true as const })),
    componentSourcesStatus: vi.fn(async () => sources),
    componentSourceSave: vi.fn(async () => ({ ok: true as const })),
    componentSourceTest: vi.fn(async () => ({ ok: false, host: 'acme.jfrog.io', message: "The file from acme.jfrog.io doesn't match the pinned checksum (config.json)." })),
    onComponentsChanged: (callback) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    },
  })
  initPlatformApi(api)
  return {
    api,
    change: async (next: ComponentsPaneStatus) => {
      status = next
      await act(async () => listeners.forEach((listener) => listener()))
    },
  }
}

const tableRow = (id: string) => document.getElementById(componentRowElementId(id)) as HTMLElement

afterEach(() => {
  initPlatformApi(null as never)
  confirmMock.mockReset()
})

describe('Settings → Components', () => {
  it('says a saved source token is on this device on Windows and in the Keychain on a Mac', () => {
    expect(componentSourceTokenSavedText('https://mirror.example', 'windows')).toBe('A token is saved for this device (DPAPI) for https://mirror.example; it is sent only there.')
    expect(componentSourceTokenSavedText('https://mirror.example', 'linux')).toBe('A token is saved for this device for https://mirror.example; it is sent only there.')
    expect(componentSourceTokenSavedText('https://mirror.example', 'mac')).toBe('A token is saved in the Keychain for https://mirror.example; it is sent only there.')
    expect(componentSourceTokenSavedText(undefined, 'windows')).not.toMatch(/Keychain/)
  })

  it('renders nothing without the desktop bridge', () => {
    initPlatformApi({} as PlatformApi)
    const { container } = render(<ComponentsSettings ollamaInventory={null} vaultPath="/vault" />)
    expect(container).toBeEmptyDOMElement()
  })

  it('does not throw when the inference bridge has no component source method', async () => {
    const errors: unknown[] = []
    const onError = (event: ErrorEvent) => {
      errors.push(event.error ?? event.message)
      event.preventDefault()
    }
    window.addEventListener('error', onError)
    initPlatformApi(testPlatformApi({
      componentsPaneStatus: vi.fn(async () => ({ rows, freeBytes: 50_000_000_000, queue: { waiting: [] }, ...mainStatus })),
      onComponentsChanged: () => () => undefined,
      // Present, but not callable: the same shape as a partial bridge the optional call does not protect.
      componentSourcesStatus: 'not-a-function' as never,
    }))
    try {
      await act(async () => {
        render(<ComponentsSettings ollamaInventory={null} vaultPath="/vault" />)
      })
      await screen.findByRole('table', { name: 'Components' })
    } finally {
      window.removeEventListener('error', onError)
    }
    expect(errors).toEqual([])
    expect(screen.queryByRole('group', { name: /download sources/i })).not.toBeInTheDocument()
  })

  it('lists every component by group with status, versions, source, sizes and running state', async () => {
    installPlatform()
    render(<ComponentsSettings ollamaInventory={{ baseUrl: 'http://127.0.0.1:11434', installed: [], loaded: [], checkedAt }} vaultPath="/vault" />)
    const table = await screen.findByRole('table', { name: 'Components' })
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toContain('Version and source')
    expect(within(table).getByRole('columnheader', { name: 'Runtimes Poutine installs' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: 'macOS and built in' })).toBeInTheDocument()
    expect(within(tableRow('ggml-base-en')).getByText('Installed')).toBeInTheDocument()
    expect(within(tableRow('ggml-base-en')).getByText('aaaaaaa')).toBeInTheDocument()
    expect(within(tableRow('ggml-base-en')).getByText('acme.jfrog.io')).toBeInTheDocument()
    expect(within(tableRow('ggml-base-en')).getByText('148 MB download · 149 MB on disk')).toBeInTheDocument()
    expect(within(tableRow('ggml-distil-large-v3')).getByText('bbbbbbb → pinned aaaaaaa')).toBeInTheDocument()
    expect(within(tableRow('ffmpeg')).getByText('How to install: Run `brew install ffmpeg`.')).toBeInTheDocument()
    expect(within(tableRow('ollama-app')).getByText(/^Running · checked /)).toBeInTheDocument()
    expect(within(tableRow('apple-speech')).getByText('Managed by macOS')).toBeInTheDocument()
    // MLX on an Intel Mac: one line instead of rows that cannot install.
    expect(document.getElementById(componentRowElementId('mlx-lm'))).toBeNull()
    expect(screen.getByText(/1 MLX components need a Mac with Apple silicon/)).toBeInTheDocument()
    expect(screen.getByText(/50 GB free on this device/)).toBeInTheDocument()
  })

  it('names Explorer and this device on Windows', async () => {
    installPlatform()
    render(
      <DeviceClassContext.Provider value="windows">
        <ComponentsSettings ollamaInventory={null} vaultPath="/vault" />
      </DeviceClassContext.Provider>,
    )
    expect((await screen.findAllByRole('button', { name: 'Show in Explorer' })).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Show in Finder' })).not.toBeInTheDocument()
    expect(screen.getByText(/50 GB free on this device/)).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Built in' })).not.toBeInTheDocument()
    expect(screen.queryByText('Managed by macOS')).not.toBeInTheDocument()
    expect(screen.queryByText(/MLX components need a Mac/)).not.toBeInTheDocument()
  })

  it('shows every optional component in one status table, each with its state and last check', async () => {
    installPlatform()
    render(<ComponentsSettings ollamaInventory={{ baseUrl: 'http://127.0.0.1:11434', installed: [], loaded: [], checkedAt, loadError: 'Ollama is not running.' }} vaultPath="/vault" />)
    const table = await screen.findByRole('table', { name: 'Component status' })
    const states = within(table).getAllByRole('row').slice(1).map((line) => [
      within(line).getByRole('rowheader').querySelector('strong')?.textContent,
      line.querySelector('td')?.textContent?.replace(/ · checked .*$/u, ''),
    ])
    expect(states).toEqual([
      ['Ollama', 'Unreachable (Ollama is not running.)'],
      // mlx-lm cannot install on this Mac, so MLX is not set up whatever the server pool says.
      ['MLX chat', 'Not set up'],
      ['Sync', 'Not set up'],
      ['LAN sync helper', 'Running'],
    ])
    expect(within(tableRow('ollama-app')).getByText(/^Unreachable \(Ollama is not running\.\) · checked /)).toBeInTheDocument()
  })

  it('installs the checked rows as one queue with their total size, and shows a free-space refusal', async () => {
    const { api } = installPlatform()
    render(<ComponentsSettings ollamaInventory={null} vaultPath="/vault" />)
    await screen.findByRole('table', { name: 'Components' })
    expect(screen.getByRole('button', { name: 'Install selected' })).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Python runtime' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Distil-Whisper ggml' }))
    expect(screen.queryByRole('checkbox', { name: 'Select whisper.cpp base.en' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Install selected (1.6 GB)' }))
    await waitFor(() => expect(api.componentsInstall).toHaveBeenCalledWith(['python-runtime', 'ggml-distil-large-v3']))
    vi.mocked(api.componentsInstall!).mockResolvedValueOnce({ ok: false, reason: 'low-disk', neededBytes: 6_000_000_000, freeBytes: 1_000_000_000 })
    fireEvent.click(within(tableRow('python-runtime')).getByRole('button', { name: 'Install' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('needs about 6 GB of free space')
  })

  it('shows progress and the queue, with Cancel per row and Cancel all', async () => {
    const { api, change } = installPlatform()
    render(<ComponentsSettings ollamaInventory={null} vaultPath="/vault" />)
    await screen.findByRole('table', { name: 'Components' })
    await change({
      rows: rows.map((candidate) => candidate.id === 'python-runtime'
        ? { ...candidate, state: { state: 'downloading', progress: { phase: 'download', receivedBytes: 35_000_000, totalBytes: 70_000_000 } }, actions: { ...none, cancel: true } }
        : candidate.id === 'ggml-distil-large-v3' ? { ...candidate, queued: true, actions: { ...none, cancel: true } } : candidate),
      queue: { running: 'python-runtime', waiting: ['ggml-distil-large-v3'] },
      ...mainStatus,
    })
    expect(within(tableRow('python-runtime')).getByText('Downloading 50% (35 MB of 70 MB)')).toBeInTheDocument()
    expect(within(tableRow('ggml-distil-large-v3')).getByText('Waiting to install')).toBeInTheDocument()
    expect(screen.getByText('Python runtime: Downloading 50% (35 MB of 70 MB)')).toHaveAttribute('aria-live', 'polite')
    fireEvent.click(within(tableRow('ggml-distil-large-v3')).getByRole('button', { name: 'Cancel' }))
    expect(api.componentsCancel).toHaveBeenCalledWith('ggml-distil-large-v3')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel all' }))
    expect(api.componentsCancelAll).toHaveBeenCalledTimes(1)
  })

  it('removes after a confirmation that names the space freed; verifies, reveals and re-checks', async () => {
    confirmMock.mockResolvedValue(true)
    const { api } = installPlatform()
    render(<ComponentsSettings ollamaInventory={null} vaultPath="/vault" />)
    await screen.findByRole('table', { name: 'Components' })
    const installed = tableRow('ggml-base-en')
    fireEvent.click(within(installed).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(api.componentsRemove).toHaveBeenCalledWith('ggml-base-en'))
    expect(at(confirmMock.mock.calls, 0)[0]).toMatchObject({ title: 'Remove whisper.cpp base.en?', message: expect.stringMatching(/^Frees 149 MB\./) })
    expect(await screen.findByText('whisper.cpp base.en removed.')).toBeInTheDocument()
    fireEvent.click(within(installed).getByRole('button', { name: 'Verify' }))
    fireEvent.click(within(installed).getByRole('button', { name: 'Show in Finder' }))
    fireEvent.click(within(tableRow('ffmpeg')).getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(api.componentsVerify).toHaveBeenCalledWith('ggml-base-en'))
    expect(api.componentsShowInFinder).toHaveBeenCalledWith('ggml-base-en')
    expect(api.componentsCheckAgain).toHaveBeenCalledTimes(1)
    expect(within(tableRow('ffmpeg')).queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument()
  })

  it('offers Reinstall after a failed Verify', async () => {
    installPlatform({ rows: rows.map((candidate) => candidate.id === 'ggml-base-en' ? { ...candidate, verified: { ok: false, message: '1 of 2 files are changed or missing (config.json). Reinstall it.' }, actions: { ...candidate.actions, install: true, verify: false } } : candidate), queue: { waiting: [] }, ...mainStatus })
    render(<ComponentsSettings ollamaInventory={null} vaultPath="/vault" />)
    await screen.findByRole('table', { name: 'Components' })
    expect(within(tableRow('ggml-base-en')).getByText(/files are changed or missing/)).toHaveClass('is-error')
    expect(within(tableRow('ggml-base-en')).getByRole('button', { name: 'Reinstall' })).toBeInTheDocument()
  })

  it("selects and scrolls to the rows a feature's Install… opens", async () => {
    installPlatform()
    render(<ComponentsSettings ollamaInventory={null} vaultPath="/vault" />)
    await screen.findByRole('table', { name: 'Components' })
    await act(async () => openComponentRows(['python-runtime', 'ggml-base-en']))
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Select Python runtime' })).toBeChecked())
    expect(screen.getByRole('checkbox', { name: 'Select Python runtime' })).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Install selected (70 MB)' })).toBeEnabled()
  })

  it('edits a download source URL and token, tests it, and says where Ollama models come from', async () => {
    const { api } = installPlatform()
    render(<ComponentsSettings ollamaInventory={null} vaultPath="/vault" />)
    const group = await screen.findByRole('group', { name: 'Hugging Face download source' })
    fireEvent.click(within(group).getByRole('radio', { name: 'Custom URL' }))
    fireEvent.change(within(group).getByRole('textbox', { name: 'Hugging Face source URL' }), { target: { value: 'https://acme.jfrog.io/artifactory/api/huggingfaceml/huggingfaceml' } })
    fireEvent.change(within(group).getByLabelText('Hugging Face token'), { target: { value: 'reader:tok' } })
    fireEvent.click(within(group).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.componentSourceSave).toHaveBeenCalledWith({ ecosystem: 'huggingface', url: 'https://acme.jfrog.io/artifactory/api/huggingfaceml/huggingfaceml', token: 'reader:tok' }))
    fireEvent.click(within(group).getByRole('button', { name: 'Test source' }))
    expect(await within(group).findByRole('alert')).toHaveTextContent("acme.jfrog.io: The file from acme.jfrog.io doesn't match the pinned checksum")
    expect(screen.getByText(/Ollama has no download-source setting of its own/)).toBeInTheDocument()
  })

  it('fills every source from one Artifactory base URL and the repository keys', async () => {
    const { api } = installPlatform()
    render(<ComponentsSettings ollamaInventory={null} vaultPath="/vault" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Fill from Artifactory…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Fill from Artifactory' })
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Artifactory base URL' }), { target: { value: 'https://acme.jfrog.io/artifactory' } })
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Hugging Face repository key' }), { target: { value: 'huggingfaceml' } })
    expect(within(dialog).queryByRole('textbox', { name: 'npm repository key' })).not.toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fill and save' }))
    await waitFor(() => expect(api.componentSourceSave).toHaveBeenCalledTimes(1))
    expect(api.componentSourceSave).toHaveBeenCalledWith({ ecosystem: 'huggingface', url: 'https://acme.jfrog.io/artifactory/api/huggingfaceml/huggingfaceml' })
  })
})
