import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { VizRenderer } from './VizRenderer'
import { SAMPLE_SPECS } from './samples'

describe('VizRenderer', () => {
  it('renders every sample spec without a validation error box', () => {
    for (const specs of Object.values(SAMPLE_SPECS)) {
      for (const spec of specs) {
        const { unmount } = render(<VizRenderer spec={spec} />)
        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
        unmount()
      }
    }
  })

  it('shows an error box listing validation errors for a malformed spec', () => {
    render(<VizRenderer spec={{ primitive: 'distribution', params: {} }} />)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Invalid visualization spec')
    expect(alert).toHaveTextContent('labels')
  })

  it('renders the bespoke component for a bespoke id (attention-explorer, no resolver: a graceful placeholder)', () => {
    render(<VizRenderer spec={{ bespoke: 'attention-explorer' }} />)
    expect(screen.getByText(/Unable to load snapshot:attention/)).toBeInTheDocument()
  })

  it('renders the bespoke component for a bespoke id (kv-cache)', () => {
    render(<VizRenderer spec={{ bespoke: 'kv-cache' }} />)
    expect(screen.getByText(/step 1 \/ /)).toBeInTheDocument()
  })

  it('switches between labelled variants (PLAN §21)', () => {
    render(
      <VizRenderer
        spec={{
          primitive: 'matrix',
          params: { data: [[0.5, 0.25]], colLabels: ['red', 'green'] },
          variants: [
            { label: 'red in front', params: { data: [[0.5, 0.25]] } },
            { label: 'green in front', params: { data: [[0.25, 0.5]] } },
          ],
        }}
      />,
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByLabelText('row 0, column 0, value 0.500')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'green in front' }))
    expect(screen.getByLabelText('row 0, column 0, value 0.250')).toBeInTheDocument()
  })

  it('rejects a single variant or one without params', () => {
    render(<VizRenderer spec={{ primitive: 'matrix', params: { data: [[1]] }, variants: [{ label: 'only', params: {} }] }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('at least 2')
  })
})
