import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { MoeRouter } from './MoeRouter'
import { at } from '../../test/at';

describe('MoeRouter', () => {
  it('renders with the default top-k and shows exactly k experts highlighted for the selected token', () => {
    render(<MoeRouter params={{ nTokens: 6, nExperts: 8, topK: 2 }} />)
    const bars = document.querySelectorAll('.learn-viz-dist-bars')
    const scoreBars = at(bars, 0)
    const highlighted = scoreBars.querySelectorAll('[data-highlight="true"]')
    expect(highlighted).toHaveLength(2)
  })

  it('changing top-k to 1 highlights exactly 1 expert', () => {
    render(<MoeRouter params={{ nTokens: 6, nExperts: 8, topK: 2 }} />)
    fireEvent.change(screen.getByLabelText(/Top-k experts per token/), { target: { value: '1' } })
    const scoreBars = at(document.querySelectorAll('.learn-viz-dist-bars'), 0)
    expect(scoreBars.querySelectorAll('[data-highlight="true"]')).toHaveLength(1)
  })

  it('changing top-k to 3 highlights exactly 3 experts', () => {
    render(<MoeRouter params={{ nTokens: 6, nExperts: 8, topK: 2 }} />)
    fireEvent.change(screen.getByLabelText(/Top-k experts per token/), { target: { value: '3' } })
    const scoreBars = at(document.querySelectorAll('.learn-viz-dist-bars'), 0)
    expect(scoreBars.querySelectorAll('[data-highlight="true"]')).toHaveLength(3)
  })

  it('flags the overloaded expert and Balance reduces its load', () => {
    render(<MoeRouter params={{ nTokens: 6, nExperts: 8, topK: 2 }} />)
    expect(screen.getByText(/Expert 3 is overloaded/)).toBeInTheDocument()

    const loadsSection = at(document.querySelectorAll<HTMLElement>('.learn-viz-dist-bars'), 1)
    const expert3Row = within(loadsSection).getByText('expert 3').closest('.learn-viz-dist-row') as HTMLElement
    expect(within(expert3Row).getByText('3')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Balance load across experts'))

    const loadsSectionAfter = at(document.querySelectorAll<HTMLElement>('.learn-viz-dist-bars'), 1)
    const expert3RowAfter = within(loadsSectionAfter).getByText('expert 3').closest('.learn-viz-dist-row') as HTMLElement
    expect(within(expert3RowAfter).getByText('2')).toBeInTheDocument()
  })

  it('selecting a different token shows its own router scores', () => {
    render(<MoeRouter params={{ nTokens: 6, nExperts: 8, topK: 2 }} />)
    const before = at(document.querySelectorAll('.learn-viz-dist-bars'), 0).textContent
    fireEvent.click(screen.getByLabelText('Token 1'))
    const after = at(document.querySelectorAll('.learn-viz-dist-bars'), 0).textContent
    expect(after).not.toEqual(before)
  })
})
