import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { GraphViz } from './GraphViz'
import { SAMPLE_SPECS } from './samples'
import { at } from '../../test/at';

describe('GraphViz', () => {
  it('renders its samples without errors', () => {
    for (const spec of at(SAMPLE_SPECS, 'graph')) {
      if (!('primitive' in spec) || spec.primitive !== 'graph') continue
      const { unmount } = render(<GraphViz params={spec.params} />)
      expect(screen.getByText(at(spec.params.nodes, 0).label)).toBeInTheDocument()
      unmount()
    }
  })

  it('the backward stepper reveals grads one node at a time', () => {
    const backwardSpec = at(SAMPLE_SPECS, 'graph').find(
      (s): s is Extract<typeof s, { primitive: 'graph' }> => 'primitive' in s && s.primitive === 'graph' && s.params.stepper === 'backward',
    )
    if (!backwardSpec) throw new Error('expected a graph sample with a backward stepper')

    render(<GraphViz params={backwardSpec.params} />)

    expect(screen.queryByText(/∇=/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Step backward'))
    expect(screen.getAllByText(/∇=/)).toHaveLength(1)

    fireEvent.click(screen.getByLabelText('Step backward'))
    expect(screen.getAllByText(/∇=/)).toHaveLength(2)

    fireEvent.click(screen.getByLabelText('Reset stepper'))
    expect(screen.queryByText(/∇=/)).not.toBeInTheDocument()
  })

  it('renders every node and edge with no stepper (full graph visible immediately)', () => {
    const forwardSpec = at(SAMPLE_SPECS, 'graph').find(
      (s): s is Extract<typeof s, { primitive: 'graph' }> => 'primitive' in s && s.primitive === 'graph' && s.params.stepper === 'forward',
    )
    if (!forwardSpec) throw new Error('expected a graph sample with a forward stepper')
    const noStepper = { ...forwardSpec.params, stepper: undefined }
    render(<GraphViz params={noStepper} />)
    expect(screen.getAllByText(/v=/).length).toBe(noStepper.nodes.filter((n) => n.value !== undefined).length)
  })

  it('labels an edge with its op (PLAN §21)', () => {
    const { getByText } = render(
      <GraphViz params={{ nodes: [{ id: 'x', label: 'x' }, { id: 'y', label: 'y' }], edges: [{ from: 'x', to: 'y', op: '× 3' }] }} />,
    )
    expect(getByText('× 3')).toBeInTheDocument()
  })

  it('draws a back edge as a curve and lays out as if it were absent (PLAN §21)', () => {
    const { container, getByText } = render(
      <GraphViz
        params={{
          nodes: [{ id: 'a', label: 'text' }, { id: 'b', label: 'model' }, { id: 'c', label: 'next token' }],
          edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a', op: 'append, repeat', back: true }],
        }}
      />,
    )
    expect(container.querySelectorAll('path.learn-viz-graph-edge')).toHaveLength(1)
    expect(getByText('append, repeat')).toBeInTheDocument()
    const xOf = (label: string) => getByText(label).closest('g')?.getAttribute('transform') ?? ''
    expect(xOf('text')).toMatch(/^translate\(20,/)
  })
})
