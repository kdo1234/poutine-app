import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { TokenMap } from './TokenMap'
import { sampleResolveSnapshot } from './samples'

describe('TokenMap', () => {
  it('shows a placeholder with no resolver', () => {
    render(<TokenMap params={{}} />)
    expect(screen.getByText(/needs the bundled token-map snapshot/)).toBeInTheDocument()
  })

  it('renders the trained scatter by default and toggles to untrained', () => {
    render(<TokenMap params={{}} resolveSnapshot={sampleResolveSnapshot} />)
    expect(screen.getByText('After training, similar tokens sit together.')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/Model/), { target: { value: 'untrained' } })
    expect(screen.getByText('Before training, token positions are essentially random.')).toBeInTheDocument()
  })

  it('hovering a point shows its token text', () => {
    render(<TokenMap params={{ trained: true }} resolveSnapshot={sampleResolveSnapshot} />)
    const catPoint = screen.getByLabelText('Token: cat')
    fireEvent.mouseEnter(catPoint)
    expect(screen.getByText('"cat"')).toBeInTheDocument()
  })
})
