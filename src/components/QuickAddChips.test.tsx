import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { quickAddChipDescription, type QuickAddChip } from '../domain/quickAddChips'
import { QuickAddChips } from './QuickAddChips'

const chip: QuickAddChip = { key: 'tag:work', kind: 'tag', label: '#work' }

describe('QuickAddChips', () => {
  it('renders nothing without chips', () => {
    const { container } = render(<QuickAddChips chips={[]} onRemove={vi.fn()} />)
    expect(container.firstChild).toBeNull()
  })

  it('shows each chip with a remove button that names it', () => {
    const onRemove = vi.fn()
    render(<QuickAddChips chips={[chip]} onRemove={onRemove} />)
    expect(screen.getByText('#work')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: `Remove ${quickAddChipDescription(chip)}` }))
    expect(onRemove).toHaveBeenCalledWith(chip)
  })
})
