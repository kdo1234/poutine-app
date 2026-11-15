import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ListCreateButton } from './ListCreateButton'

describe('ListCreateButton', () => {
  it('keeps its specific accessible label without rendering tooltips', () => {
    render(<ListCreateButton label="New task" onClick={vi.fn()} />)

    expect(screen.getByRole('button', { name: 'New task' })).not.toHaveAttribute('data-tooltip')
    expect(screen.getByRole('button', { name: 'New task' })).not.toHaveAttribute('title')
  })
})
