import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AttentionExplorer } from './AttentionExplorer'
import { sampleResolveSnapshot } from './samples'

describe('AttentionExplorer', () => {
  it('shows a graceful placeholder when no snapshot resolver is configured (no kernel path, PROD-2)', () => {
    render(<AttentionExplorer params={{}} />)
    expect(screen.getByText(/Unable to load snapshot:attention:0:0/)).toBeInTheDocument()
  })

  it('works from the bundled snapshot with no kernel at all', () => {
    render(<AttentionExplorer params={{}} resolveSnapshot={sampleResolveSnapshot} />)
    expect(screen.getByText(/Full attention pattern, layer 0 head 0/)).toBeInTheDocument()
    expect(screen.getByLabelText('Attend from token 0: the')).toBeInTheDocument()
  })

  it('changing layer/head re-reads the snapshot', () => {
    render(<AttentionExplorer params={{}} resolveSnapshot={sampleResolveSnapshot} />)
    fireEvent.change(screen.getByLabelText(/Layer/), { target: { value: '1' } })
    expect(screen.getByText(/Full attention pattern, layer 1 head 0/)).toBeInTheDocument()
  })

  it('highlights the selected query token and shows its causal attention row', () => {
    render(<AttentionExplorer params={{}} resolveSnapshot={sampleResolveSnapshot} />)
    fireEvent.click(screen.getByLabelText('Attend from token 1: cat'))
    expect(screen.getByLabelText('Attend from token 1: cat').getAttribute('data-selected')).toBe('true')
    // Causal: query token 1 attends to tokens 0 and 1 only.
    expect(document.querySelectorAll('.learn-viz-dist-value')).toHaveLength(2)
  })
})
