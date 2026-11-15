import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { BpeStepper } from './BpeStepper'
import { SAMPLE_SPECS } from './samples'
import { at } from '../../test/at';

describe('BpeStepper', () => {
  it('renders its samples without errors', () => {
    for (const spec of at(SAMPLE_SPECS, 'bespoke')) {
      if (!('bespoke' in spec) || spec.bespoke !== 'bpe-stepper') continue
      const { unmount } = render(<BpeStepper params={spec.params as { text: string; merges?: number }} />)
      expect(document.querySelector('.learn-viz-bpe')).toBeInTheDocument()
      unmount()
    }
  })

  it('starts unmerged and steps forward one merge at a time, shrinking the sequence', () => {
    render(<BpeStepper params={{ text: 'aaabdaaabac' }} />)

    expect(screen.getByText(/11 tokens after 0 merges/)).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Next merge'))
    expect(screen.getByText(/9 tokens after 1 merge/)).toBeInTheDocument()
    expect(screen.getByText(/"a" \+ "a" → Z \(count 4\)/)).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Next merge'))
    expect(screen.getByText(/7 tokens after 2 merges/)).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Next merge'))
    expect(screen.getByText(/5 tokens after 3 merges/)).toBeInTheDocument()

    // No pair repeats in "XdXac" -> nothing left to merge.
    expect(screen.getByLabelText('Next merge')).toBeDisabled()

    fireEvent.click(screen.getByLabelText('Previous merge'))
    expect(screen.getByText(/7 tokens after 2 merges/)).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Reset stepper'))
    expect(screen.getByText(/11 tokens after 0 merges/)).toBeInTheDocument()
    expect(screen.getByLabelText('Previous merge')).toBeDisabled()
  })
})
