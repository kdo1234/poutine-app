import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { DistributionViz } from './DistributionViz'
import { SAMPLE_SPECS, sampleResolveSnapshot } from './samples'
import { at } from '../../test/at';

describe('DistributionViz', () => {
  it('renders its samples without errors', () => {
    for (const spec of at(SAMPLE_SPECS, 'distribution')) {
      if (!('primitive' in spec) || spec.primitive !== 'distribution') continue
      const { unmount } = render(<DistributionViz params={spec.params} resolveSnapshot={sampleResolveSnapshot} />)
      // A static sample has its own labels; a snapshot-sourced one gets its labels from the resolved data.
      if (spec.params.labels) {
        expect(screen.getByText(at(spec.params.labels, 0))).toBeInTheDocument()
      } else {
        expect(document.querySelector('.learn-viz-dist-row')).toBeInTheDocument()
      }
      unmount()
    }
  })

  it('changing the temperature slider changes the rendered probabilities', () => {
    render(
      <DistributionViz
        params={{ labels: ['cat', 'dog', 'car'], logits: [2, 1, 0.1], controls: ['temperature'] }}
      />,
    )
    const slider = screen.getByLabelText(/Temperature/) as HTMLInputElement
    const before = screen.getAllByText(/^0\.\d{3}$/).map((el) => el.textContent)

    fireEvent.change(slider, { target: { value: '2' } })

    const after = screen.getAllByText(/^0\.\d{3}$/).map((el) => el.textContent)
    expect(after).not.toEqual(before)
  })

  it('resolves a snapshot:next-token source to labels and logits', () => {
    render(<DistributionViz params={{ source: 'snapshot:next-token:0' }} resolveSnapshot={sampleResolveSnapshot} />)
    expect(screen.getByText('mat')).toBeInTheDocument()
    expect(screen.getByText('rug')).toBeInTheDocument()
  })

  it('shows a placeholder when a snapshot source has no resolver', () => {
    render(<DistributionViz params={{ source: 'snapshot:next-token:0' }} />)
    expect(screen.getByText(/Unable to load snapshot:next-token:0/)).toBeInTheDocument()
  })

  it('greys out bars filtered by top-k', () => {
    render(
      <DistributionViz
        params={{ labels: ['a', 'b', 'c'], probs: [0.7, 0.2, 0.1], controls: ['topk'] }}
      />,
    )
    const slider = screen.getByLabelText(/Top-k/) as HTMLInputElement
    fireEvent.change(slider, { target: { value: '1' } })

    const rows = document.querySelectorAll('.learn-viz-dist-row')
    expect(at(rows, 0).getAttribute('data-filtered')).toBe('false')
    expect(at(rows, 1).getAttribute('data-filtered')).toBe('true')
    expect(at(rows, 2).getAttribute('data-filtered')).toBe('true')
  })
})
