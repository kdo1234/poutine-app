import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { VizFrame } from './VizFrame'

describe('VizFrame', () => {
  it('keeps the figure class order the visuals already use', () => {
    render(
      <VizFrame className="learn-viz-rotating-vector">
        <p>Angle between A and B</p>
      </VizFrame>,
    )
    const figure = screen.getByText('Angle between A and B').closest('figure')
    expect(figure?.className).toBe('learn-viz-root learn-viz-rotating-vector learn-viz-figure')
  })
})
