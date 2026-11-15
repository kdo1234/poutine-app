import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OptimizerRace } from './OptimizerRace'

describe('OptimizerRace', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders at step 0 with all three optimizers in the legend', () => {
    render(<OptimizerRace params={{ start: [-3, 2] }} />)
    expect(screen.getByText(/0 \/ 30 steps/)).toBeInTheDocument()
    expect(screen.getByText('Plain gradient descent')).toBeInTheDocument()
    expect(screen.getByText('Momentum')).toBeInTheDocument()
    expect(screen.getByText('Adam')).toBeInTheDocument()
  })

  it('Play advances the step counter over time', () => {
    render(<OptimizerRace params={{ start: [-3, 2] }} />)
    fireEvent.click(screen.getByLabelText('Play the optimizer race'))

    act(() => {
      vi.advanceTimersByTime(150 * 5)
    })

    expect(screen.getByText(/5 \/ 30 steps/)).toBeInTheDocument()
  })

  it('Pause stops the race, and Reset returns it to step 0', () => {
    render(<OptimizerRace params={{ start: [-3, 2] }} />)
    fireEvent.click(screen.getByLabelText('Play the optimizer race'))
    act(() => {
      vi.advanceTimersByTime(150 * 3)
    })
    expect(screen.getByText(/3 \/ 30 steps/)).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Pause the optimizer race'))
    act(() => {
      vi.advanceTimersByTime(150 * 3)
    })
    expect(screen.getByText(/3 \/ 30 steps/)).toBeInTheDocument() // did not advance further

    fireEvent.click(screen.getByLabelText('Reset the optimizer race'))
    expect(screen.getByText(/0 \/ 30 steps/)).toBeInTheDocument()
  })

  it('stops automatically at the last step', () => {
    render(<OptimizerRace params={{ start: [-3, 2] }} />)
    fireEvent.click(screen.getByLabelText('Play the optimizer race'))
    act(() => {
      vi.advanceTimersByTime(150 * 40)
    })
    expect(screen.getByText(/30 \/ 30 steps/)).toBeInTheDocument()
    expect(screen.getByLabelText('Play the optimizer race')).toBeInTheDocument()
  })

  it('A11-7 (WCAG 2.5.7): the start point moves with arrow keys and with the x and y sliders, not only by dragging', () => {
    render(<OptimizerRace params={{ start: [-3, 2] }} />)
    const start = screen.getByRole('button', { name: /Start point \(-3\.0, 2\.0\)/ })
    fireEvent.keyDown(start, { key: 'ArrowRight' })
    fireEvent.keyDown(start, { key: 'ArrowUp', shiftKey: true })
    expect(screen.getByRole('button', { name: /Start point \(-2\.9, 2\.5\)/ })).toBeInTheDocument()
    fireEvent.change(screen.getByRole('slider', { name: /Start x/ }), { target: { value: '1' } })
    expect(screen.getByRole('button', { name: /Start point \(1\.0, 2\.5\)/ })).toBeInTheDocument()
  })
})
