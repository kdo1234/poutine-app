import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Gridworld } from './Gridworld'

describe('Gridworld', () => {
  it('imagine: two rights from cell 0 with a slip at cell 1 split 50/50 between cells 1 and 2', () => {
    render(<Gridworld params={{ mode: 'imagine', slipAt: 1 }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Right →' }))
    fireEvent.click(screen.getByRole('button', { name: 'Right →' }))
    expect(screen.getByText('cell 1: 50%')).toBeInTheDocument()
    expect(screen.getByText('cell 2: 50%')).toBeInTheDocument()
    expect(screen.getByText(/reaches cell 2 only 50% of the time/)).toBeInTheDocument()
  })

  it('imagine: reset returns to certainty at the start cell', () => {
    render(<Gridworld params={{ mode: 'imagine', slipAt: 1 }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Right →' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
    expect(screen.getByText('cell 0: 100%')).toBeInTheDocument()
  })

  it('frames: right, right, right, left from pixel 2 plays 2 → 3 → 4 → 4 → 3', () => {
    render(<Gridworld params={{ mode: 'frames' }} />)
    for (const key of ['Right →', 'Right →', 'Right →', '← Left']) fireEvent.click(screen.getByRole('button', { name: key }))
    expect(screen.getByText('2 → 3 → 4 → 4 → 3')).toBeInTheDocument()
  })
})
