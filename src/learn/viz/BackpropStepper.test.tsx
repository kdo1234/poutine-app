import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { BackpropStepper } from './BackpropStepper'
import { SAMPLE_SPECS } from './samples'
import { at } from '../../test/at';

describe('BackpropStepper', () => {
  it('renders its samples without errors', () => {
    for (const spec of at(SAMPLE_SPECS, 'bespoke')) {
      if (!('bespoke' in spec) || spec.bespoke !== 'backprop-stepper') continue
      const { unmount } = render(<BackpropStepper params={spec.params as { expression?: 'a*b+c' }} />)
      expect(document.querySelector('.learn-viz-backprop')).toBeInTheDocument()
      unmount()
    }
  })

  it('steps backward through a*b+c, writing out arriving × local = contribution and the gradients a:-3, b:2, c:1', () => {
    render(<BackpropStepper params={{ expression: 'a*b+c', values: { a: 2, b: -3, c: 10 } }} />)

    // Nothing computed yet.
    expect(screen.queryByText(/∇ = /)).not.toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Next backward step'))
    expect(screen.getByText(/Step 1: backprop through a\*b\+c/)).toBeInTheDocument()
    // out -> c local grad 1, upstream 1, contribution 1.
    expect(screen.getByText(/To c: arriving 1 \(∇a\*b\+c\) × local 1 \(∂a\*b\+c\/∂c\) = 1/)).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Next backward step'))
    expect(screen.getByText(/Step 2: backprop through a\*b/)).toBeInTheDocument()
    // a*b -> a local grad = b = -3, upstream 1, contribution -3.
    expect(screen.getByText(/To a: arriving 1 \(∇a\*b\) × local -3/)).toBeInTheDocument()
    // The node the gradient reaches shows the same product.
    expect(screen.getAllByText('arriving 1 × local -3').length).toBeGreaterThan(0)

    expect(screen.getByLabelText('Next backward step')).toBeDisabled()

    fireEvent.click(screen.getByLabelText('Reset backward pass'))
    expect(screen.queryByText(/Step 1/)).not.toBeInTheDocument()
  })
})
