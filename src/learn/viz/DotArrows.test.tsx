import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { DotArrows } from './DotArrows'

describe('DotArrows', () => {
  it('renders with the initial arrows from params', () => {
    render(<DotArrows params={{ a: [3, 0], b: [0, 3] }} />)
    expect(screen.getByText(/A = \(3.0, 0.0\)/)).toBeInTheDocument()
  })

  it('same direction gives a big positive caption', () => {
    render(<DotArrows params={{ a: [2, 0], b: [1, 0] }} />)
    fireEvent.change(screen.getByLabelText(/Arrow B angle/), { target: { value: '0' } })
    expect(screen.getByText(/pointing the same way → big positive/i, { selector: 'p.learn-viz-caption' })).toBeInTheDocument()
  })

  it('perpendicular arrows give a zero caption', () => {
    render(<DotArrows params={{ a: [2, 0], b: [1, 0] }} />)
    fireEvent.change(screen.getByLabelText(/Arrow B angle/), { target: { value: '90' } })
    expect(screen.getByText(/at right angles → zero/i, { selector: 'p.learn-viz-caption' })).toBeInTheDocument()
  })

  it('opposite arrows give a negative caption', () => {
    render(<DotArrows params={{ a: [2, 0], b: [1, 0] }} />)
    fireEvent.change(screen.getByLabelText(/Arrow B angle/), { target: { value: '180' } })
    expect(screen.getByText(/pointing opposite ways → negative/i, { selector: 'p.learn-viz-caption' })).toBeInTheDocument()
  })

  it('the dot product value updates as the angle changes', () => {
    render(<DotArrows params={{ a: [2, 0], b: [1, 0] }} />)
    const readDot = () => screen.getByText(/Dot product A·B =/).textContent ?? ''
    const same = readDot()
    fireEvent.change(screen.getByLabelText(/Arrow B angle/), { target: { value: '180' } })
    const opposite = readDot()
    expect(same).not.toEqual(opposite)
  })

  it('the length slider changes the reported arrow length', () => {
    render(<DotArrows params={{ a: [2, 0], b: [1, 0] }} />)
    fireEvent.change(screen.getByLabelText(/Arrow A length/), { target: { value: '4' } })
    expect(screen.getByText(/A = \(4.0, 0.0\), length 4.00/)).toBeInTheDocument()
  })

  it('draws B\'s shadow on A and says when it points backwards (PLAN §21)', () => {
    const { container } = render(<DotArrows params={{ a: [2, 0], b: [-1, 2], showProjection: true }} />)
    expect(container.querySelector('.learn-viz-dot-shadow[data-negative="true"]')).toBeInTheDocument()
    expect(screen.getByText(/shadow on A's line: -1.00 \(pointing backwards\)/)).toBeInTheDocument()
  })
})
