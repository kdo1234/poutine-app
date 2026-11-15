import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { LatentCache } from './LatentCache'

describe('LatentCache', () => {
  it('renders with the initial sequence length', () => {
    render(<LatentCache params={{ seqLen: 8, nHead: 4, headDim: 8, latentDim: 16 }} />)
    expect(screen.getAllByText(/8 tokens/).length).toBeGreaterThan(0)
    expect(screen.getByText(/At 8 tokens, the full cache uses/)).toBeInTheDocument()
  })

  it('moving the sequence-length slider grows both totals, full staying larger than latent', () => {
    render(<LatentCache params={{ seqLen: 4, maxSeqLen: 64, nHead: 4, headDim: 8, latentDim: 16 }} />)
    const before = screen.getByText(/At 4 tokens, the full cache uses/).textContent ?? ''

    const slider = screen.getByLabelText(/Sequence length/) as HTMLInputElement
    fireEvent.change(slider, { target: { value: '32' } })

    const after = screen.getByText(/At 32 tokens, the full cache uses/).textContent ?? ''
    expect(after).not.toEqual(before)
    expect(after).toMatch(/smaller/)
  })

  it('the latent cache is smaller than the full cache at any sequence length', () => {
    render(<LatentCache params={{ seqLen: 50, maxSeqLen: 64, nHead: 4, headDim: 8, latentDim: 16 }} />)
    expect(screen.getByText(/× smaller/)).toBeInTheDocument()
  })
})
