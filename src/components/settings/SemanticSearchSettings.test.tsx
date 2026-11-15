import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { urlHost } from '../../domain/loopbackUrl'
import { SemanticSearchSettings } from './SemanticSearchSettings'

describe('SemanticSearchSettings', () => {
  it('shows the Semantic Search heading and the embedding model select', () => {
    render(<SemanticSearchSettings
      workspaceReady
      ollamaInventory={null}
      embeddingModel=""
      onEmbeddingModelChange={vi.fn()}
      embeddingHost={urlHost('http://127.0.0.1:11434')}
    />)
    expect(screen.getByRole('heading', { name: 'Semantic Search', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Embedding model' })).toBeInTheDocument()
  })
})
