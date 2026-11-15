import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SimilarityGrid } from './SimilarityGrid'

function lossText(): number {
  return Number(screen.getByText(/^\d+\.\d\d$/, { selector: 'strong' }).textContent)
}

describe('SimilarityGrid', () => {
  it('untrained, no image picks its own caption; trained, all do and the loss falls', () => {
    render(<SimilarityGrid params={{}} />)
    expect(screen.getByText(/0 of 3 images pick their own caption/)).toBeInTheDocument()
    const before = lossText()
    fireEvent.change(screen.getByLabelText(/Training/), { target: { value: '1' } })
    expect(screen.getByText(/3 of 3 images pick their own caption/)).toBeInTheDocument()
    expect(lossText()).toBeLessThan(before)
  })

  it('outlines the true pairs on the diagonal', () => {
    const { container } = render(<SimilarityGrid params={{ images: ['a', 'b'], captions: ['A', 'B'] }} />)
    expect(container.querySelectorAll('[data-diagonal="true"]')).toHaveLength(2)
  })

  it('lower temperature sharpens the trained model: its loss drops', () => {
    render(<SimilarityGrid params={{}} />)
    fireEvent.change(screen.getByLabelText(/Training/), { target: { value: '1' } })
    const warm = lossText()
    fireEvent.change(screen.getByLabelText(/Temperature/), { target: { value: '0.1' } })
    expect(lossText()).toBeLessThan(warm)
  })
})
