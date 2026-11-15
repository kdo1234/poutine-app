import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { RotatingVector } from './RotatingVector'

describe('RotatingVector', () => {
  it('renders with a default position of 0', () => {
    render(<RotatingVector params={{}} />)
    expect(screen.getByText(/Vector A is at position 0/)).toBeInTheDocument()
  })

  it('moving the position slider keeps the angle between the two vectors constant', () => {
    render(<RotatingVector params={{ frequency: 0.4, offset: 3 }} />)
    const slider = screen.getByLabelText(/Position/) as HTMLInputElement

    const readAngle = () => {
      const text = screen.getByText(/Angle between A and B:/).textContent ?? ''
      return Number(text.match(/([\d.]+)°/)?.[1])
    }

    const angleAtZero = readAngle()
    expect(angleAtZero).toBeGreaterThan(0)

    fireEvent.change(slider, { target: { value: '5' } })
    expect(readAngle()).toBeCloseTo(angleAtZero, 0)

    fireEvent.change(slider, { target: { value: '12' } })
    expect(readAngle()).toBeCloseTo(angleAtZero, 0)
  })

  it('a larger offset produces a larger (but still constant) angle between the vectors', () => {
    const readAngle = () => Number((screen.getByText(/Angle between A and B:/).textContent ?? '').match(/([\d.]+)°/)?.[1])

    const small = render(<RotatingVector params={{ frequency: 0.4, offset: 3 }} />)
    const smallOffsetAngle = readAngle()
    small.unmount()

    render(<RotatingVector params={{ frequency: 0.4, offset: 8 }} />)
    const largeOffsetAngle = readAngle()

    expect(largeOffsetAngle).toBeGreaterThan(smallOffsetAngle)
  })
})
