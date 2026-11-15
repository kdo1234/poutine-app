import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { PatchGrid } from './PatchGrid'

describe('PatchGrid', () => {
  it('cuts an 8 × 8 picture into 16 tokens of 12 numbers at patch size 2', () => {
    render(<PatchGrid params={{ size: 8, patch: 2 }} />)
    expect(screen.getByText('16 tokens')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Patch \d+$/ })).toHaveLength(16)
    expect(screen.getByText(/each 2 × 2 × 3 = 12 numbers/)).toBeInTheDocument()
  })

  it('bigger patches make fewer, fatter tokens', () => {
    render(<PatchGrid params={{ size: 8, patch: 2 }} />)
    fireEvent.change(screen.getByLabelText(/Patch size/), { target: { value: '2' } }) // sizes [1, 2, 4] → 4
    expect(screen.getByText('4 tokens')).toBeInTheDocument()
    expect(screen.getByText(/each 4 × 4 × 3 = 48 numbers/)).toBeInTheDocument()
  })

  it('selecting a token names its place in the sequence', () => {
    render(<PatchGrid params={{ size: 8, patch: 4 }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Patch 2' }))
    expect(screen.getByText(/Patch 2 \(row 1, column 2\) is token 2/)).toBeInTheDocument()
  })
})
