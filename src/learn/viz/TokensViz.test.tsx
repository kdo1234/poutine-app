import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { TokensViz } from './TokensViz'
import { SAMPLE_SPECS } from './samples'
import { at } from '../../test/at';

describe('TokensViz', () => {
  it('renders its samples without errors', () => {
    for (const spec of at(SAMPLE_SPECS, 'tokens')) {
      if (!('primitive' in spec) || spec.primitive !== 'tokens') continue
      const { unmount, container } = render(<TokensViz params={spec.params} />)
      expect(container.querySelector('.learn-viz-root')).toBeInTheDocument()
      unmount()
    }
  })

  it('bytes mode renders one chip per UTF-8 byte', () => {
    const { container } = render(<TokensViz params={{ mode: 'bytes', text: 'ab' }} />)
    const chips = container.querySelectorAll('.learn-viz-token-chip')
    expect(chips).toHaveLength(2)
    expect(at(chips, 0).textContent).toBe('61')
    expect(at(chips, 1).textContent).toBe('62')
  })

  it('bpe mode falls back to characters when no tokens are given', () => {
    const { container } = render(<TokensViz params={{ mode: 'bpe', text: 'hi!' }} />)
    expect(container.querySelectorAll('.learn-viz-token-chip')).toHaveLength(3)
  })

  it('bpe mode uses provided tokens when present', () => {
    const { container } = render(<TokensViz params={{ mode: 'bpe', tokens: ['He', 'llo'] }} />)
    const chips = container.querySelectorAll('.learn-viz-token-chip')
    expect(chips).toHaveLength(2)
    expect(at(chips, 0).textContent).toBe('He')
  })

  it('generate mode reveals one token at a time via the step button', () => {
    render(<TokensViz params={{ mode: 'generate', tokens: ['a', 'b', 'c'] }} />)
    expect(document.querySelectorAll('.learn-viz-token-chip')).toHaveLength(1)
    fireEvent.click(screen.getByLabelText('Generate next token'))
    expect(document.querySelectorAll('.learn-viz-token-chip')).toHaveLength(2)
  })

  it('batch mode shows targets shifted by one from inputs', () => {
    render(<TokensViz params={{ mode: 'batch', tokens: ['a', 'b', 'c', 'd'], blockSize: 2, batchSize: 1 }} />)
    expect(screen.getByText('batch 0 — input')).toBeInTheDocument()
    expect(screen.getByText('batch 0 — target (shifted +1)')).toBeInTheDocument()
  })
})
