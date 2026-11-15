import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SpacetimePatches } from './SpacetimePatches'

describe('SpacetimePatches', () => {
  it('8 frames of 8 × 8 in boxes 2 deep and 4 wide: 16 tokens of 96 numbers', () => {
    render(<SpacetimePatches params={{ framesPerBox: 2, patch: 4 }} />)
    expect(screen.getByText('16 tokens')).toBeInTheDocument()
    expect(screen.getByText(/each 2 × 4 × 4 × 3 = 96 numbers/)).toBeInTheDocument()
    expect(screen.getByText(/16 × 16 = 256 scores per layer/)).toBeInTheDocument()
  })

  it('deeper boxes halve the token count', () => {
    render(<SpacetimePatches params={{ framesPerBox: 2, patch: 4 }} />)
    fireEvent.change(screen.getByLabelText(/Frames per box/), { target: { value: '2' } }) // OPTIONS[2] = 4
    expect(screen.getByText('8 tokens')).toBeInTheDocument()
  })

  it('steps through tokens and names the frames each one spans', () => {
    render(<SpacetimePatches params={{ framesPerBox: 2, patch: 4 }} />)
    expect(screen.getByText(/Token 1 spans frames 1–2/)).toBeInTheDocument()
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole('button', { name: 'Next token' }))
    expect(screen.getByText(/Token 5 spans frames 3–4/)).toBeInTheDocument()
  })
})
