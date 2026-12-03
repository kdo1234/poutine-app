import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearEngineRegistryForTests, registerSpeechEngine } from '../services/engines/engineRegistry'
import type { SpeechEngine } from '../services/engines/engineTypes'
import { OnDeviceModelsSettings, type OnDeviceModelsSettingsProps } from './OnDeviceModelsSettings'

const manager = vi.hoisted(() => ({
  pullOllamaModel: vi.fn(async (_model: string, _baseUrl: string, _options?: { onProgress?: (p: { fraction: number | null }) => void }) => undefined),
  deleteOllamaModel: vi.fn(async () => undefined),
  readOllamaModelSourceChoice: vi.fn(async () => ({ default: 'ollama' as const, overrides: {} })),
  saveOllamaModelSourceChoice: vi.fn(async (choice: unknown) => { void choice }),
  readOllamaHuggingFaceSource: vi.fn(async () => ({ url: 'https://acme.jfrog.io/artifactory/api/huggingfaceml/hf-remote', custom: true })),
}))
vi.mock('../services/ollamaModelManager', () => manager)

const confirmMock = vi.fn(async (_options: { title: string; message: string }) => true)
vi.mock('../platform/confirmDestructive', () => ({
  confirmDestructiveAction: (options: { title: string; message: string }) => confirmMock(options),
}))

const GiB = 1024 ** 3

function props(overrides: Partial<OnDeviceModelsSettingsProps> = {}): OnDeviceModelsSettingsProps {
  return {
    ollamaBaseUrl: 'http://localhost:11434',
    ollamaInventory: { baseUrl: 'http://localhost:11434', checkedAt: '2026-09-26T00:00:00Z', installed: [{ name: 'granite4.1:8b', model: 'granite4.1:8b' }], loaded: [] },
    onRefreshOllama: vi.fn(),
    selectedModel: { provider: 'ollama', model: 'granite4.1:8b' },
    onSelectModel: vi.fn(),
    embeddingModel: 'nomic-embed-text',
    ...overrides,
  }
}

function row(name: string) {
  return screen.getByText(name).closest('.mlx-model-row') as HTMLElement
}

describe('OnDeviceModelsSettings (desktop)', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'poutine', { configurable: true, value: { systemMemoryBytes: () => 16 * GiB } })
    manager.pullOllamaModel.mockClear()
    manager.deleteOllamaModel.mockClear()
    manager.saveOllamaModelSourceChoice.mockClear()
    confirmMock.mockClear()
  })

  afterEach(() => {
    Reflect.deleteProperty(window, 'poutine')
    clearEngineRegistryForTests()
  })

  it('flags an Ollama-registry model whose build is not the pinned one, with Re-pull and Keep', async () => {
    const inventory = { baseUrl: 'http://localhost:11434', checkedAt: '2026-09-26T00:00:00Z', installed: [{ name: 'granite4.1:8b', model: 'granite4.1:8b', digest: `sha256:${'0'.repeat(64)}` }], loaded: [] }
    render(<OnDeviceModelsSettings {...props({ ollamaInventory: inventory })} />)
    const granite = row('Granite 4.1 8B')
    expect(within(granite).getByText('Upstream changed: not the verified build')).toBeInTheDocument()
    expect(within(granite).getByRole('button', { name: 'Re-pull' })).toHaveAttribute('title', expect.stringContaining('current build'))
    fireEvent.click(within(granite).getByRole('button', { name: 'Re-pull' }))
    await waitFor(() => expect(manager.pullOllamaModel).toHaveBeenCalledWith('granite4.1:8b', 'http://localhost:11434', expect.anything()))
    fireEvent.click(within(row('Granite 4.1 8B')).getByRole('button', { name: 'Keep' }))
    await waitFor(() => expect(within(row('Granite 4.1 8B')).queryByText(/Upstream changed/)).toBeNull())
    expect(within(row('Granite 4.1 8B')).getByText('Downloaded')).toBeInTheDocument()
    expect(manager.deleteOllamaModel).not.toHaveBeenCalled()
  })

  it('lists chat, embedding and speech models with size, RAM, licence and the recommended pick', async () => {
    render(<OnDeviceModelsSettings {...props()} />)
    expect(screen.getByRole('heading', { name: /^on-device models$/i })).toBeInTheDocument()
    // gemma4:12b is the recommended (and first-run default) chat model on a Mac it fits.
    await waitFor(() => expect(within(row('Gemma 4 12B')).getByText(/recommended/i)).toBeInTheDocument())
    const granite = row('Granite 4.1 8B')
    expect(within(granite).getByText(/in use/i)).toBeInTheDocument()
    expect(within(granite).getByText(/5(\.0)? GB download · ≈6\.\d GB RAM · Apache-2\.0/)).toBeInTheDocument()
    expect(within(row('Nemotron 3 33B')).getByText(/more memory than this device can spare/i)).toBeInTheDocument()
    expect(screen.getByText('nomic-embed-text')).toBeInTheDocument()
    expect(screen.getByText('Apple SpeechAnalyzer')).toBeInTheDocument()
  })

  it.each([
    ['Gemma 4 12B', 'https://ai.google.dev/gemma/terms', 'Gemma Terms of Use text'],
    ['Nemotron 3 33B', 'https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/', 'NVIDIA Open Model License text'],
  ])('links %s to its licence text and shows no link on an open-source model', async (label, url, linkName) => {
    render(<OnDeviceModelsSettings {...props()} />)
    const link = await within(row(label)).findByRole('link', { name: linkName })
    expect(link).toHaveAttribute('href', url)
    expect(link).toHaveAttribute('target', '_blank')
    expect(within(row('Granite 4.1 8B')).queryByRole('link')).toBeNull()
  })

  it('shows the CC-BY-4.0 attribution line for canary', async () => {
    render(<OnDeviceModelsSettings {...props()} />)
    const canary = row('NVIDIA Canary 1B v2 (MLX Q8)')
    expect(await within(canary).findByRole('link', { name: 'CC-BY-4.0 text' })).toHaveAttribute('href', 'https://creativecommons.org/licenses/by/4.0/')
    expect(within(canary).getByText(/licensed under CC-BY-4\.0/)).toBeInTheDocument()
  })

  it('downloads an Ollama model with progress and refreshes the inventory', async () => {
    let report: ((p: { fraction: number | null }) => void) | undefined
    let finish: () => void = () => undefined
    manager.pullOllamaModel.mockImplementationOnce(async (_model, _baseUrl, options) => {
      report = options?.onProgress
      await new Promise<void>((resolve) => { finish = resolve })
    })
    const onRefreshOllama = vi.fn()
    render(<OnDeviceModelsSettings {...props({ onRefreshOllama })} />)
    fireEvent.click(within(row('Granite 4.1 3B')).getByRole('button', { name: /^download$/i }))
    await waitFor(() => expect(manager.pullOllamaModel).toHaveBeenCalledWith('granite4.1:3b', 'http://localhost:11434', expect.any(Object)))
    act(() => report?.({ fraction: 0.4 }))
    expect(within(row('Granite 4.1 3B')).getByText('Downloading 40%')).toBeInTheDocument()
    await act(async () => finish())
    expect(onRefreshOllama).toHaveBeenCalled()
  })

  it('downloads from Ollama or Hugging Face: one device-wide choice, a per-model override, and Reset all to default', async () => {
    render(<OnDeviceModelsSettings {...props()} />)
    const granite = row('Granite 4.1 3B')
    await waitFor(() => expect(within(granite).getByText('Downloads from Ollama')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('radio', { name: 'Hugging Face' }))
    expect(screen.getByText(/GGUF files from your mirror https:\/\/acme\.jfrog\.io\/artifactory\/api\/huggingfaceml\/hf-remote/)).toBeInTheDocument()
    expect(within(granite).getByText(/^Downloads from your mirror .*: ibm-granite\/granite-4\.1-3b-GGUF, 2\.\d GB$/)).toBeInTheDocument()
    await waitFor(() => expect(manager.saveOllamaModelSourceChoice).toHaveBeenLastCalledWith({ default: 'huggingface', overrides: {} }))
    // One model back to Ollama; the rest follow the device-wide choice.
    fireEvent.change(within(granite).getByLabelText('Download Granite 4.1 3B from'), { target: { value: 'ollama' } })
    expect(within(granite).getByText('Downloads from Ollama')).toBeInTheDocument()
    expect(within(row('Gemma 4 12B')).getByText(/^Downloads from your mirror/)).toBeInTheDocument()
    await waitFor(() => expect(manager.saveOllamaModelSourceChoice).toHaveBeenLastCalledWith({ default: 'huggingface', overrides: { 'granite4.1:3b': 'ollama' } }))
    fireEvent.click(screen.getByRole('button', { name: /reset all to default/i }))
    expect(within(granite).getByText(/^Downloads from your mirror/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /reset all to default/i })).toBeNull()
    await waitFor(() => expect(manager.saveOllamaModelSourceChoice).toHaveBeenLastCalledWith({ default: 'huggingface', overrides: {} }))
    // The download starts only after the choice is saved (main reads it).
    fireEvent.click(within(granite).getByRole('button', { name: /^download$/i }))
    await waitFor(() => expect(manager.pullOllamaModel).toHaveBeenCalled())
    expect(manager.saveOllamaModelSourceChoice.mock.invocationCallOrder.at(-1)!).toBeLessThan(manager.pullOllamaModel.mock.invocationCallOrder.at(-1)!)
  })

  it('deletes after confirmation', async () => {
    const onRefreshOllama = vi.fn()
    render(<OnDeviceModelsSettings {...props({ onRefreshOllama, selectedModel: { provider: 'ollama', model: 'gemma4:26b' } })} />)
    fireEvent.click(within(row('Granite 4.1 8B')).getByRole('button', { name: /^delete$/i }))
    await waitFor(() => expect(manager.deleteOllamaModel).toHaveBeenCalledWith('granite4.1:8b', 'http://localhost:11434'))
    expect(confirmMock.mock.calls[0]?.[0].message).toMatch(/GB/)
    expect(onRefreshOllama).toHaveBeenCalled()
  })

  it('warns in the confirmation when the model is the one in use', async () => {
    render(<OnDeviceModelsSettings {...props({ selectedModel: { provider: 'ollama', model: 'granite4.1:8b' } })} />)
    fireEvent.click(within(row('Granite 4.1 8B')).getByRole('button', { name: /^delete$/i }))
    await waitFor(() => expect(confirmMock).toHaveBeenCalled())
    expect(confirmMock.mock.calls.at(-1)?.[0].message).toMatch(/in use/)
  })

  it('asks for consent before an OS-managed download and only then prepares with consent', async () => {
    const prepare = vi.fn(async () => undefined)
    registerSpeechEngine({
      id: 'apple-speechanalyzer',
      label: 'Apple SpeechAnalyzer',
      local: true,
      availability: async () => ({ state: 'needsDownload', managedBySystem: true, sizeBytes: 80_000_000 }),
      prepare,
    } as unknown as SpeechEngine)
    render(<OnDeviceModelsSettings {...props()} />)
    const speech = row('Apple SpeechAnalyzer')
    const button = await within(speech).findByRole('button', { name: /download…/i })
    fireEvent.click(button)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/managed by macOS/i)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: /^cancel$/i }))
    expect(prepare).not.toHaveBeenCalled()
    fireEvent.click(within(speech).getByRole('button', { name: /download…/i }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^download$/i }))
    await waitFor(() => expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ consentToSystemDownload: true })))
  })

  it('offers Use on this host when the selected model is the same name on another host', () => {
    const onSelectModel = vi.fn()
    render(<OnDeviceModelsSettings {...props({
      onSelectModel,
      selectedModel: { provider: 'ollama', model: 'granite4.1:8b', baseUrl: 'http://mac-a.local:11434' },
    })} />)
    const granite = row('Granite 4.1 8B')
    expect(within(granite).queryByText(/^in use$/i)).toBeNull()
    fireEvent.click(within(granite).getByRole('button', { name: /^use$/i }))
    expect(onSelectModel).toHaveBeenCalledWith({
      provider: 'ollama',
      model: 'granite4.1:8b',
      baseUrl: 'http://localhost:11434',
    })
  })

  it.each([
    ['an Apple silicon Mac', { state: 'not-installed', missing: ['MLX chat (mlx-lm)'], missingIds: ['mlx-lm'], downloadBytes: 90_000_000, externalMissing: [] }, 'Not installed: needs MLX chat (mlx-lm) (90 MB).'],
    ['an Intel Mac', { state: 'unsupported', missing: [], missingIds: [], downloadBytes: 0, externalMissing: [], unsupportedReason: 'MLX chat (mlx-lm) needs a Mac with Apple silicon.' }, 'MLX chat models need a Mac with Apple silicon.'],
  ])('MLX chat models on %s link to Settings → Components', async (_mac, status, text) => {
    Object.defineProperty(window, 'poutine', { configurable: true, value: { systemMemoryBytes: () => 16 * GiB, componentFeatureStatus: async () => status } })
    render(<OnDeviceModelsSettings {...props()} />)
    expect((await screen.findAllByText(text)).length).toBeGreaterThan(0)
    if (status.state === 'unsupported') expect(screen.queryByText('mlx-community/Qwen3.5-2B-4bit')).toBeNull()
    else expect(screen.getAllByRole('button', { name: 'Install…' }).length).toBeGreaterThan(1)
  })

  it('does not offer download/delete for a remote Ollama', () => {
    render(<OnDeviceModelsSettings {...props({ ollamaBaseUrl: 'http://192.168.1.20:11434' })} />)
    expect(within(row('Granite 4.1 8B')).queryByRole('button', { name: /^delete$/i })).toBeNull()
    expect(within(row('Granite 4.1 3B')).queryByRole('button', { name: /^download$/i })).toBeNull()
    expect(screen.queryByRole('radiogroup', { name: 'Download models from' })).toBeNull()
    expect(screen.getByText(/192\.168\.1\.20:11434/)).toBeInTheDocument()
  })
})
