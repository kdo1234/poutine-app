import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { catalogOllamaChatModels } from '../../config/appConfig'
import { at } from '../../test/at'
import { ModelSettings } from './ModelSettings'

describe('ModelSettings', () => {
  it('shows the Model heading and the model chooser', () => {
    const model = at(catalogOllamaChatModels, 0)
    render(<ModelSettings
      selectedModel={model}
      availableModels={[model]}
      modelReadinessReason={() => ''}
      modelOptionLabel={(item) => item.model}
      onSelectModel={vi.fn()}
    />)
    expect(screen.getByRole('heading', { name: 'Model', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeInTheDocument()
  })
})
