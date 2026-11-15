import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { VizGallery } from './VizGallery'
import { SAMPLE_SPECS } from './samples'

describe('VizGallery', () => {
  it('renders a section per primitive with no alerts', () => {
    render(<VizGallery />)
    for (const primitive of Object.keys(SAMPLE_SPECS)) {
      expect(screen.getByRole('heading', { name: primitive })).toBeInTheDocument()
    }
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('gives every drawing a figure caption as its text alternative (A11-7)', () => {
    const { container } = render(<VizGallery />)
    const drawings = [...container.querySelectorAll('svg[aria-hidden="true"]')]
    expect(drawings.length).toBeGreaterThan(0)
    const uncaptioned = drawings.filter((svg) => !svg.closest('figure')?.querySelector(':scope > figcaption')?.textContent?.trim())
    expect(uncaptioned.map((svg) => svg.getAttribute('class'))).toEqual([])
  })
})
