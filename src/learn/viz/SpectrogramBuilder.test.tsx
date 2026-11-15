import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SpectrogramBuilder } from './SpectrogramBuilder'

describe('SpectrogramBuilder', () => {
  it('a low note then a high note: loudest at 2, 2, 5, 5', () => {
    render(<SpectrogramBuilder params={{ k1: 2, k2: 5 }} />)
    expect(screen.getByText('2, 2, 5, 5')).toBeInTheDocument()
  })

  it('changing the second note moves its bright cells', () => {
    render(<SpectrogramBuilder params={{ k1: 2, k2: 5 }} />)
    fireEvent.change(screen.getByLabelText(/Second note/), { target: { value: '7' } })
    expect(screen.getByText('2, 2, 7, 7')).toBeInTheDocument()
  })

  it('shows 4 frames × 9 frequencies', () => {
    const { container } = render(<SpectrogramBuilder params={{}} />)
    expect(container.querySelectorAll('tbody tr')).toHaveLength(4)
    expect(container.querySelectorAll('tbody tr:first-child td')).toHaveLength(9)
  })

  it('shows frame 1 times a test wave: a match piles up, a mismatch cancels (PLAN §21)', () => {
    render(<SpectrogramBuilder params={{ k1: 2, k2: 5, showProducts: true }} />)
    expect(screen.getByText('8.0')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(/Test wave for frame 1/), { target: { value: '3' } })
    expect(screen.getByText('0.0')).toBeInTheDocument()
  })
})
