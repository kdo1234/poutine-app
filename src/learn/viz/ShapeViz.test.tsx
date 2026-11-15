import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ShapeViz } from './ShapeViz'
import { SAMPLE_SPECS } from './samples'
import { at } from '../../test/at';

describe('ShapeViz', () => {
  it('renders its samples without errors', () => {
    for (const spec of at(SAMPLE_SPECS, 'shape')) {
      if (!('primitive' in spec) || spec.primitive !== 'shape') continue
      const { unmount } = render(<ShapeViz params={spec.params} />)
      expect(screen.getByText(at(spec.params.tensors, 0).name)).toBeInTheDocument()
      unmount()
    }
  })

  it('shows each tensor dim as a chip', () => {
    render(
      <ShapeViz
        params={{
          tensors: [
            { name: 'x', shape: ['B', 'T', 'C'], dims: ['B', 'T', 'C'] },
            { name: 'y', shape: ['B', 'T', 4], dims: ['B', 'T', 'D'] },
          ],
          op: 'matmul',
        }}
      />,
    )
    expect(screen.getByText('op: matmul')).toBeInTheDocument()
    expect(screen.getAllByText('B')).toHaveLength(2)
    expect(screen.getByText('4')).toBeInTheDocument()
  })
})
