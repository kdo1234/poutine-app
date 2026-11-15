import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ModelLicenceNote } from './ModelLicenceNote'

describe('ModelLicenceNote', () => {
  it('links the licence text and shows the CC-BY credit', () => {
    render(<ModelLicenceNote entry={{ label: 'Canary', licence: 'CC-BY-4.0' }} />)
    expect(screen.getByRole('link', { name: 'CC-BY-4.0 text' })).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByText(/Canary: NVIDIA, licensed under CC-BY-4\.0/)).toBeInTheDocument()
  })
  it('renders nothing for an open-source licence or no entry', () => {
    const { container } = render(<><ModelLicenceNote entry={{ label: 'G', licence: 'MIT' }} /><ModelLicenceNote entry={undefined} /></>)
    expect(container).toBeEmptyDOMElement()
  })
})
