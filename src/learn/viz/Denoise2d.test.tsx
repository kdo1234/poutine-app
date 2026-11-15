import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Denoise2d } from './Denoise2d'

describe('Denoise2d', () => {
  it('starts as pure noise at σ = 10 and ends on the data at σ = 0', () => {
    render(<Denoise2d params={{}} />)
    expect(screen.getByText(/Noise size σ = 10\.00/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(/Step/), { target: { value: '12' } })
    expect(screen.getByText(/every sample has landed on one of the four data points/)).toBeInTheDocument()
  })

  it('has no guidance slider unless asked', () => {
    render(<Denoise2d params={{}} />)
    expect(screen.queryByLabelText(/Guidance scale/)).toBeNull()
  })

  it('guidance: scale 0 ignores the caption, scale 1 and above sends every sample to the bottom row', () => {
    render(<Denoise2d params={{ guidance: true, scale: 3 }} />)
    expect(screen.getByText('100%')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(/Guidance scale/), { target: { value: '0' } })
    expect(Number(screen.getByText(/^\d+%$/).textContent?.replace('%', ''))).toBeLessThan(100)
  })

  it('draws the denoiser\'s pull as a field of arrows (PLAN §21)', () => {
    const { container } = render(<Denoise2d params={{ field: true }} />)
    expect(container.querySelectorAll('line.learn-viz-denoise-field').length).toBeGreaterThan(20)
  })
})
