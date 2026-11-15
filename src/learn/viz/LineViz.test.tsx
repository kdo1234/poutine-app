import { fireEvent, render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { LineViz } from './LineViz'
import { SAMPLE_SPECS } from './samples'
import { at } from '../../test/at';

const trainVal = [
  { label: 'train', x: [0, 1, 2], y: [1, 0.5, 0.1] },
  { label: 'val', x: [0, 1, 2], y: [1, 0.7, 0.4] },
]

describe('LineViz', () => {
  it('renders its samples without errors', () => {
    for (const spec of at(SAMPLE_SPECS, 'line')) {
      if (!('primitive' in spec) || spec.primitive !== 'line') continue
      const { unmount, container } = render(<LineViz params={spec.params} />)
      expect(container.querySelector('svg.learn-viz-line-svg')).toBeInTheDocument()
      expect(container.querySelector('path.learn-viz-line-path')).toBeInTheDocument()
      unmount()
    }
  })

  it('renders a path per provided series with a legend', () => {
    const { container, getByText } = render(
      <LineViz params={{ series: trainVal }} />,
    )
    expect(container.querySelectorAll('path.learn-viz-line-path')).toHaveLength(2)
    expect(getByText('train')).toBeInTheDocument()
    expect(getByText('val')).toBeInTheDocument()
  })

  it('a control slider on a fn plot changes the plotted path', () => {
    const { getByLabelText, container } = render(
      <LineViz params={{ fn: 'normal-pdf', xRange: [-5, 5], controls: ['std'] }} />,
    )
    const before = container.querySelector('path.learn-viz-line-path')?.getAttribute('d')
    const slider = getByLabelText(/std/) as HTMLInputElement
    fireEvent.change(slider, { target: { value: '2.5' } })
    const after = container.querySelector('path.learn-viz-line-path')?.getAttribute('d')
    expect(after).not.toEqual(before)
  })

  it('draws labelled points, arrows and named axes (PLAN §21)', () => {
    const { container, getByText } = render(
      <LineViz
        params={{
          points: [{ x: 0.66, y: 0.42, label: 'mat' }],
          arrows: [{ from: [0, 0], to: [0, 1], label: 'cat' }, { from: [0, 0], to: [0.87, -0.5], dashed: true }],
          axes: { x: 'p', y: 'loss' },
          equalAspect: true,
        }}
      />,
    )
    expect(container.querySelectorAll('circle.learn-viz-line-point')).toHaveLength(1)
    expect(container.querySelectorAll('line.learn-viz-line-arrow')).toHaveLength(2)
    expect(container.querySelector('line.learn-viz-line-arrow[stroke-dasharray]')).toBeInTheDocument()
    expect(getByText('mat')).toBeInTheDocument()
    expect(getByText('cat')).toBeInTheDocument()
    expect(getByText('loss')).toBeInTheDocument()
  })

  it('draws bar groups with a legend entry each (PLAN §21)', () => {
    const { container, getByText } = render(
      <LineViz params={{ series: [{ label: 'calibrated', x: [0.5, 1], y: [0.5, 1] }], bars: [{ label: 'accuracy', x: [0.6, 0.9], y: [0.5, 0.7] }] }} />,
    )
    expect(container.querySelectorAll('rect.learn-viz-line-bar')).toHaveLength(2)
    expect(getByText('accuracy')).toBeInTheDocument()
  })

  it('lists series that share a label once', () => {
    const { getAllByText } = render(
      <LineViz params={{ series: [{ label: 'straight', color: 0, x: [0, 1], y: [0, 1] }, { label: 'straight', color: 0, x: [1, 2], y: [1, 0] }, { label: 'curved', color: 1, x: [0, 1], y: [1, 0] }] }} />,
    )
    expect(getAllByText('straight')).toHaveLength(1)
  })

  it('A11-7: is a figure with a generated caption (series, x/y ranges, labelled points) and dashes series 2+', () => {
    const { container } = render(
      <LineViz params={{ series: trainVal, points: [{ x: 2, y: 0.1, label: 'end' }], yFromZero: false }} />,
    )
    const figure = container.querySelector('figure')
    expect(figure).not.toBeNull()
    expect(figure?.querySelector('figcaption')?.textContent).toBe('Line chart with 2 series: train, val. x from 0 to 2. y from 0.1 to 1. Points: end (2, 0.1).')
    const firstSource = [...container.querySelectorAll('path.learn-viz-line-path')]
    const first = at(firstSource, 0)
    const second = at(firstSource, 1)
    expect(first.getAttribute('stroke-dasharray')).toBeNull()
    expect(second.getAttribute('stroke-dasharray')).toBe('6 3')
  })
})
