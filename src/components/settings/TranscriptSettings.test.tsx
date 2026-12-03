import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TranscriptSettings } from './TranscriptSettings'

describe('TranscriptSettings', () => {
  it('shows the Speech to Text heading and the backend radios', () => {
    render(<TranscriptSettings
      transcriptBackend="apple-speech"
      onSelectTranscriptBackend={vi.fn()}
      transcriptLanguage="auto"
      onSelectTranscriptLanguage={vi.fn()}
      transcriptOnDeviceOnly={false}
      onTranscriptOnDeviceOnlyChange={vi.fn()}
      mobileBuild={false}
      platform={{ isMobile: false, deviceClass: 'mac' }}
    />)
    expect(screen.getByRole('heading', { name: 'Speech to Text Backend', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Apple Speech' })).toBeChecked()
    expect(screen.getAllByRole('radio').length).toBeGreaterThan(1)
  })
})
