import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { TranscriptTextDisplay } from './TranscriptObjectPanel'

describe('TranscriptTextDisplay ghost text (E2)', () => {
  it('shows the live partial after the committed transcript, visually distinct', () => {
    render(<TranscriptTextDisplay value="Hello there." ghostText="Riley will review" expanded={false} onToggleExpanded={() => undefined} />)
    const transcript = screen.getByLabelText('Transcript')
    expect(transcript.textContent).toBe('Hello there. Riley will review')
    const ghost = transcript.querySelector('.transcript-ghost-text')
    expect(ghost?.textContent).toBe('Riley will review')
    expect(ghost?.getAttribute('aria-hidden')).toBe('true')
  })

  it('shows only the ghost text while nothing is committed yet', () => {
    render(<TranscriptTextDisplay value="" ghostText="Hello" expanded={false} onToggleExpanded={() => undefined} />)
    expect(screen.getByLabelText('Transcript').textContent).toBe('Hello')
  })

  it('renders no ghost element without a partial', () => {
    render(<TranscriptTextDisplay value="Done." expanded={false} onToggleExpanded={() => undefined} />)
    expect(screen.getByLabelText('Transcript').querySelector('.transcript-ghost-text')).toBeNull()
  })
})
