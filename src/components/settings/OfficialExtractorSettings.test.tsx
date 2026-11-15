import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { OfficialExtractorSettings } from './OfficialExtractorSettings'

describe('OfficialExtractorSettings', () => {
  it('shows the Official Task Extractor heading and the edit button', () => {
    render(<OfficialExtractorSettings
      workspaceReady
      officialExtractorDraft=""
      onOfficialExtractorChange={vi.fn()}
      onReloadOfficialExtractor={vi.fn()}
      vaultConfigFileErrors={[]}
    />)
    expect(screen.getByRole('heading', { name: 'Official Task Extractor', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit Rules…' })).toBeInTheDocument()
  })
})
