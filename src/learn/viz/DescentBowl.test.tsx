import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { DescentBowl } from './DescentBowl'

describe('DescentBowl', () => {
  it('renders with a default step size and caption', () => {
    render(<DescentBowl params={{ start: -4 }} />)
    expect(screen.getByText(/x = -4.000 after 0 steps/)).toBeInTheDocument()
  })

  it('a too-large step size overshoots and diverges after a few steps', () => {
    render(<DescentBowl params={{ start: 4, stepSize: 1.2 }} />)
    expect(screen.getByText(/never settles/)).toBeInTheDocument()

    const step = screen.getByLabelText('Step the ball down the bowl')
    for (let i = 0; i < 6; i++) fireEvent.click(step)

    const match = screen.getByText(/x = .* after 6 steps/).textContent ?? ''
    const value = Number(match.match(/x = (-?[\d.]+)/)?.[1])
    expect(Math.abs(value)).toBeGreaterThan(4) // grew past the start, rather than settling
  })

  it('a well-chosen step size settles near the bottom quickly', () => {
    render(<DescentBowl params={{ start: 4, stepSize: 0.5 }} />)
    expect(screen.getByText(/settles at the bottom/)).toBeInTheDocument()

    const step = screen.getByLabelText('Step the ball down the bowl')
    fireEvent.click(step)

    expect(screen.getByText(/x = 0.000 after 1 step/)).toBeInTheDocument()
  })

  it('a too-small step size crawls: after a few steps it is still far from 0', () => {
    render(<DescentBowl params={{ start: 4, stepSize: 0.02 }} />)
    expect(screen.getByText(/crawls/)).toBeInTheDocument()

    const step = screen.getByLabelText('Step the ball down the bowl')
    for (let i = 0; i < 3; i++) fireEvent.click(step)

    const match = screen.getByText(/x = .* after 3 steps/).textContent ?? ''
    const value = Number(match.match(/x = (-?[\d.]+)/)?.[1])
    expect(value).toBeGreaterThan(3) // barely moved off 4
  })

  it('Reset returns the ball to the start position', () => {
    render(<DescentBowl params={{ start: -4, stepSize: 0.5 }} />)
    fireEvent.click(screen.getByLabelText('Step the ball down the bowl'))
    expect(screen.getByText(/after 1 step/)).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Reset the ball'))
    expect(screen.getByText(/x = -4.000 after 0 steps/)).toBeInTheDocument()
  })

  it('moving the step-size slider updates the classification caption', () => {
    render(<DescentBowl params={{ start: -4 }} />)
    const slider = screen.getByLabelText(/Step size/) as HTMLInputElement
    fireEvent.change(slider, { target: { value: '1.2' } })
    expect(screen.getByText(/never settles/)).toBeInTheDocument()
  })
})
