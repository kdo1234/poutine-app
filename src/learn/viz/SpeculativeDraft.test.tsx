import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SpeculativeDraft } from './SpeculativeDraft'

describe('SpeculativeDraft', () => {
  it('renders with no rounds run yet', () => {
    render(<SpeculativeDraft params={{}} />)
    expect(screen.getByText('Press Step to run a round.')).toBeInTheDocument()
    expect(screen.getByText(/Big-model passes saved so far:/)).toHaveTextContent('0')
  })

  it('Step runs a round and accumulates saved passes over multiple rounds', () => {
    render(<SpeculativeDraft params={{ k: 4, acceptanceRate: 1 }} />)
    const step = screen.getByLabelText('Step one speculative-decoding round')

    fireEvent.click(step)
    // acceptanceRate 1 accepts the whole draft: 4 accepted + 1 bonus = 5 produced, 4 passes saved.
    expect(screen.getByText(/This round: 4 of 4 drafted tokens accepted/)).toBeInTheDocument()
    expect(screen.getByText(/Big-model passes saved so far:/)).toHaveTextContent('4')

    fireEvent.click(step)
    expect(screen.getByText(/Big-model passes saved so far:/)).toHaveTextContent('8')
  })

  it('acceptanceRate 0 never saves a pass', () => {
    render(<SpeculativeDraft params={{ k: 4, acceptanceRate: 0 }} />)
    fireEvent.click(screen.getByLabelText('Step one speculative-decoding round'))
    expect(screen.getByText(/This round: 0 of 4 drafted tokens accepted/)).toBeInTheDocument()
    expect(screen.getByText(/Big-model passes saved so far:/)).toHaveTextContent('0')
  })

  it('Reset clears the round history', () => {
    render(<SpeculativeDraft params={{ k: 4, acceptanceRate: 1 }} />)
    fireEvent.click(screen.getByLabelText('Step one speculative-decoding round'))
    expect(screen.getByLabelText('Reset speculative decoding')).not.toBeDisabled()

    fireEvent.click(screen.getByLabelText('Reset speculative decoding'))
    expect(screen.getByText('Press Step to run a round.')).toBeInTheDocument()
    expect(screen.getByText(/Big-model passes saved so far:/)).toHaveTextContent('0')
  })

  it('changing k resets the round history', () => {
    render(<SpeculativeDraft params={{ k: 4, acceptanceRate: 1 }} />)
    fireEvent.click(screen.getByLabelText('Step one speculative-decoding round'))
    expect(screen.getByText(/Big-model passes saved so far:/)).toHaveTextContent('4')

    fireEvent.change(screen.getByLabelText(/Draft length/), { target: { value: '2' } })
    expect(screen.getByText('Press Step to run a round.')).toBeInTheDocument()
  })
})
