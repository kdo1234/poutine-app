import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OllamaModelInventory } from '../../services/aiCore'
import { resetSettingStoresForTests } from '../../services/settingStore'
import { installSettingsPlatform } from '../../test/settingsPlatform'
import { TextRecognitionSettings } from './TextRecognitionSettings'

const pull = vi.fn(async (_model: string, _baseUrl: string, _options?: unknown) => undefined)
vi.mock('../../services/ollamaModelManager', () => ({ pullOllamaModel: (model: string, baseUrl: string, options?: unknown) => pull(model, baseUrl, options) }))

const baseUrl = 'http://localhost:11434'
const inventory = (names: string[]): OllamaModelInventory => ({ baseUrl, installed: names.map((name) => ({ name, model: name })), loaded: [], checkedAt: '2026-06-01T12:00:00.000Z' })

beforeEach(() => { pull.mockClear() })
afterEach(() => { resetSettingStoresForTests() })

describe('TextRecognitionSettings', () => {
  it('shows the model as installed, with Install disabled', async () => {
    installSettingsPlatform()
    render(<TextRecognitionSettings ollamaBaseUrl={baseUrl} ollamaInventory={inventory(['qwen2.5vl:7b'])} ollamaInventoryError="" onRefreshOllama={vi.fn()} />)
    expect(await screen.findByText('qwen2.5vl:7b is installed.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Install Model' })).toBeDisabled()
  })

  it('says Ollama is not running, and installs a missing model with the model manager pull, then refreshes the inventory', async () => {
    installSettingsPlatform()
    const refresh = vi.fn()
    const view = render(<TextRecognitionSettings ollamaBaseUrl={baseUrl} ollamaInventory={null} ollamaInventoryError="connect ECONNREFUSED" onRefreshOllama={refresh} />)
    expect(await screen.findByText(/Ollama is not running/u)).toBeInTheDocument()
    view.rerender(<TextRecognitionSettings ollamaBaseUrl={baseUrl} ollamaInventory={inventory(['llama3.2:3b'])} ollamaInventoryError="" onRefreshOllama={refresh} />)
    expect(await screen.findByText('qwen2.5vl:7b is not installed.')).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Install Model' }))
    await waitFor(() => expect(pull).toHaveBeenCalledWith('qwen2.5vl:7b', baseUrl, expect.anything()))
    await waitFor(() => expect(refresh).toHaveBeenCalled())
  })

  it('stores the model name and the agreement threshold (stepped, clamped) in the app settings', async () => {
    const platform = installSettingsPlatform()
    const user = userEvent.setup()
    render(<TextRecognitionSettings ollamaBaseUrl={baseUrl} ollamaInventory={inventory([])} ollamaInventoryError="" onRefreshOllama={vi.fn()} />)
    const field = await screen.findByRole('textbox', { name: 'Ollama vision model' })
    await user.clear(field)
    await user.type(field, ' minicpm-v:8b {Enter}')
    await waitFor(() => expect(platform.api.writeAppSettings).toHaveBeenCalledWith(expect.objectContaining({ ocrOllamaModel: 'minicpm-v:8b' })))
    const slider = screen.getByRole('slider', { name: 'Agreement needed to use the Ollama text' })
    expect(slider).toHaveAttribute('min', '0.5')
    expect(slider).toHaveAttribute('max', '0.95')
    expect(slider).toHaveAttribute('step', '0.05')
    fireEvent.change(slider, { target: { value: '0.85' } })
    await waitFor(() => expect(platform.api.writeAppSettings).toHaveBeenCalledWith(expect.objectContaining({ ocrAgreementThreshold: 0.85 })))
    await user.click(screen.getByRole('checkbox', { name: 'Read pages a second time with an Ollama vision model' }))
    await waitFor(() => expect(platform.api.writeAppSettings).toHaveBeenCalledWith(expect.objectContaining({ ocrOllamaEnabled: false })))
  })
})
