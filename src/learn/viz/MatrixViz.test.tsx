import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { MatrixViz } from './MatrixViz'
import { SAMPLE_SPECS, sampleResolveSnapshot } from './samples'
import { at } from '../../test/at';

describe('MatrixViz', () => {
  it('renders its samples without errors', () => {
    for (const spec of at(SAMPLE_SPECS, 'matrix')) {
      if (!('primitive' in spec) || spec.primitive !== 'matrix') continue
      const { unmount } = render(<MatrixViz params={spec.params} resolveSnapshot={sampleResolveSnapshot} />)
      expect(document.querySelector('.learn-viz-matrix-table')).toBeInTheDocument()
      unmount()
    }
  })

  it('resolves a snapshot:attention:<layer>:<head> source', async () => {
    render(<MatrixViz params={{ source: 'snapshot:attention:0:0' }} resolveSnapshot={sampleResolveSnapshot} />)
    expect(await screen.findByLabelText(/row 0, column 0, value 1.000/)).toBeInTheDocument()
  })

  it('resolves a snapshot:positions source', async () => {
    render(<MatrixViz params={{ source: 'snapshot:positions' }} resolveSnapshot={sampleResolveSnapshot} />)
    expect(await screen.findByLabelText(/row 0, column 1, value 0.800/)).toBeInTheDocument()
  })

  it('shows a placeholder when a snapshot source has no resolver', () => {
    render(<MatrixViz params={{ source: 'snapshot:attention:0:0' }} />)
    expect(screen.getByText(/Unable to load snapshot:attention:0:0/)).toBeInTheDocument()
  })

  it('masks future positions under a causal mask', () => {
    render(
      <MatrixViz
        params={{
          data: [
            [1, 0],
            [0.5, 0.5],
          ],
          mask: 'causal',
        }}
      />,
    )
    const cells = document.querySelectorAll('.learn-viz-matrix-cell')
    // row 0, col 1 is a future position relative to row 0 and must be masked
    expect(at(cells, 1).getAttribute('data-masked')).toBe('true')
    // row 1, col 0 is a past position and must not be masked
    expect(at(cells, 2).getAttribute('data-masked')).toBe('false')
  })

  it('shows a readout when a cell is activated', () => {
    render(<MatrixViz params={{ data: [[0.25, 0.75]] }} />)
    const button = screen.getByLabelText('row 0, column 1, value 0.750')
    fireEvent.click(button)
    expect(screen.getByText(/row 0, column 1: 0.7500/)).toBeInTheDocument()
  })

  it('marks hidden cells but keeps their values (PLAN §21)', () => {
    const { container, getByLabelText } = render(<MatrixViz params={{ data: [[1, 2], [3, 4]], hidden: [[0, 1]] }} />)
    expect(container.querySelectorAll('td[data-hidden="true"]')).toHaveLength(1)
    expect(getByLabelText('row 0, column 1, hidden, value 2.000')).toBeInTheDocument()
  })
})
