import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Codebook } from './Codebook'

describe('Codebook', () => {
  it('nearest: snaps (0.8, 0.3) to token id 1, as on the image-tokens page', () => {
    render(<Codebook params={{ mode: 'nearest', entries: [[0, 0], [1, 0], [0, 1]], latent: [0.8, 0.3] }} />)
    expect(screen.getByText('Token id 1')).toBeInTheDocument()
    expect(screen.getByText(/0: 0\.73, 1: 0\.13, 2: 1\.13/)).toBeInTheDocument()
  })

  it('nearest: moving the latent up picks entry 2', () => {
    render(<Codebook params={{ mode: 'nearest', entries: [[0, 0], [1, 0], [0, 1]], latent: [0.8, 0.3] }} />)
    fireEvent.change(screen.getByLabelText(/Latent x/), { target: { value: '0.1' } })
    fireEvent.change(screen.getByLabelText(/Latent y/), { target: { value: '0.9' } })
    expect(screen.getByText('Token id 2')).toBeInTheDocument()
  })

  it('residual: 0.8 becomes ids 2, 0 with errors 0.2 then 0.05, as on the audio-codec page', () => {
    render(<Codebook params={{ mode: 'residual', value: 0.8 }} />)
    expect(screen.getByText('2, 0')).toBeInTheDocument()
    expect(screen.getByText('0.2000')).toBeInTheDocument()
    expect(screen.getByText('0.0500')).toBeInTheDocument()
  })

  it('residual: a third level adds a third id', () => {
    render(<Codebook params={{ mode: 'residual', value: 0.8 }} />)
    fireEvent.change(screen.getByLabelText(/Levels/), { target: { value: '3' } })
    expect(screen.getByText(/3 levels give 3 token ids/)).toBeInTheDocument()
  })

  it('draws each level\'s leftover as a bar (PLAN §21)', () => {
    const { container } = render(<Codebook params={{ mode: 'residual', value: 0.8 }} />)
    expect(container.querySelectorAll('.learn-viz-leftover-bar').length).toBeGreaterThan(0)
  })
})
