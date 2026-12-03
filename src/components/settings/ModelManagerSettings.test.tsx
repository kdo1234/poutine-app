import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { catalogOllamaChatModels } from '../../config/appConfig'
import { urlHost } from '../../domain/loopbackUrl'
import { at } from '../../test/at'
import { ModelManagerSettings } from './ModelManagerSettings'

describe('ModelManagerSettings', () => {
  it('shows the Model manager heading and the Validate button', () => {
    render(<ModelManagerSettings
      selectedModel={at(catalogOllamaChatModels, 0)}
      ollamaBaseUrl="http://127.0.0.1:11434"
      onOllamaBaseUrlChange={vi.fn()}
      ollamaInventoryStatus="idle"
      ollamaInventory={null}
      ollamaInventoryError=""
      onRefreshOllama={vi.fn()}
      onRunCommand={vi.fn()}
      openParallelRequests={0}
      activeBackgroundJobCount={0}
      platform={{ isMac: true, canRestartOllama: true, capabilities: { speechCapture: false, paperDrawing: false, lanSync: false, localInference: true, secureKeyStorage: true, quickCapture: false } }}
      embeddingHost={urlHost('http://127.0.0.1:11434')}
    />)
    expect(screen.getByRole('heading', { name: 'Model manager', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Validate' })).toBeInTheDocument()
  })
})
