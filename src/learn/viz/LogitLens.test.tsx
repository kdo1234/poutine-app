import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { LogitLens } from './LogitLens'
import { sampleResolveSnapshot } from './samples'

describe('LogitLens', () => {
  it('shows a placeholder with no resolver', () => {
    render(<LogitLens params={{}} />)
    expect(screen.getByText(/needs the bundled logit-lens snapshot/)).toBeInTheDocument()
  })

  it('shows one column per layer and sharpens toward the final layer', () => {
    render(<LogitLens params={{}} resolveSnapshot={sampleResolveSnapshot} />)
    expect(screen.getByText('layer 0')).toBeInTheDocument()
    expect(screen.getByText('layer 1')).toBeInTheDocument()
    expect(screen.getByText('layer 2')).toBeInTheDocument()

    // At position 0, the sample data's top probability increases from layer 0 to the final layer.
    expect(screen.getByText(/The guess sharpens from/)).toBeInTheDocument()
  })

  it('moving the position slider changes which token is being predicted', () => {
    render(<LogitLens params={{}} resolveSnapshot={sampleResolveSnapshot} />)
    const before = screen.getByText(/Each layer's best guess for what comes after/).textContent
    fireEvent.change(screen.getByLabelText(/Position/), { target: { value: '2' } })
    const after = screen.getByText(/Each layer's best guess for what comes after/).textContent
    expect(after).not.toEqual(before)
  })
})
