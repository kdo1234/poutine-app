import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { catalogOllamaChatModels } from '../../config/appConfig'
import { at } from '../../test/at'
import { clearEngineRegistryForTests, registerSpeechEngine } from '../../services/engines/engineRegistry'
import type { SpeechEngine } from '../../services/engines/engineTypes'
import { MobileComponentsSettings } from './MobileComponentsSettings'

describe('MobileComponentsSettings', () => {
  afterEach(() => clearEngineRegistryForTests())

  it('shows the Components pane heading', () => {
    render(<MobileComponentsSettings
      mlxModels={[]}
      selectedModel={at(catalogOllamaChatModels, 0)}
      onDownloadMlx={vi.fn()}
      onCancelMlx={vi.fn()}
      onDeleteMlx={vi.fn()}
      onSelectModel={vi.fn()}
    />)
    expect(screen.getByRole('heading', { name: 'Components', level: 2 })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Allow download' })).toBeNull()
  })

  it('Allow download consents to the system speech model and does not open a dialog', async () => {
    const prepare = vi.fn(async () => undefined)
    registerSpeechEngine({
      id: 'apple-speechanalyzer',
      label: 'Apple SpeechAnalyzer',
      local: true,
      availability: async () => ({ state: 'needsDownload', managedBySystem: true }),
      prepare,
    } as unknown as SpeechEngine)
    render(<MobileComponentsSettings
      mlxModels={[]}
      selectedModel={at(catalogOllamaChatModels, 0)}
      onDownloadMlx={vi.fn()}
      onCancelMlx={vi.fn()}
      onDeleteMlx={vi.fn()}
      onSelectModel={vi.fn()}
    />)
    const button = await screen.findByRole('button', { name: 'Allow download' })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(button)
    await waitFor(() => expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ consentToSystemDownload: true })))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
