import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { KvCache } from './KvCache'
import { SAMPLE_SPECS } from './samples'
import { at } from '../../test/at';

describe('KvCache', () => {
  it('renders its samples without errors', () => {
    for (const spec of at(SAMPLE_SPECS, 'bespoke')) {
      if (!('bespoke' in spec) || spec.bespoke !== 'kv-cache') continue
      const { unmount } = render(<KvCache params={spec.params as { tokens?: string[] }} />)
      expect(document.querySelector('.learn-viz-kv-cache')).toBeInTheDocument()
      unmount()
    }
  })

  it('Step increments the cache shape and the without/with-cache tally', () => {
    render(<KvCache params={{ tokens: ['a', 'b', 'c', 'd'], nHead: 4, headDim: 8 }} />)

    expect(screen.getByText(/K shape \(1, 4, 1, 8\)/)).toBeInTheDocument()
    expect(screen.getByText(/step 1 \/ 4/)).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Step generation'))
    expect(screen.getByText(/K shape \(1, 4, 2, 8\)/)).toBeInTheDocument()
    expect(screen.getByText(/step 2 \/ 4/)).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Step generation'))
    fireEvent.click(screen.getByLabelText('Step generation'))
    expect(screen.getByText(/K shape \(1, 4, 4, 8\)/)).toBeInTheDocument()
    expect(screen.getByLabelText('Step generation')).toBeDisabled()

    fireEvent.click(screen.getByLabelText('Reset generation'))
    expect(screen.getByText(/K shape \(1, 4, 1, 8\)/)).toBeInTheDocument()
  })

  it('tallies total rows: without cache is triangular, with cache is linear', () => {
    render(<KvCache params={{ tokens: ['a', 'b', 'c'] }} />)
    fireEvent.click(screen.getByLabelText('Step generation'))
    fireEvent.click(screen.getByLabelText('Step generation'))
    // At step 3: without-cache total = 1+2+3 = 6, with-cache total = 3.
    const totalRow = screen.getByText('total').closest('tr')!
    expect(totalRow).toHaveTextContent('6')
    expect(totalRow).toHaveTextContent('3')
  })
})
