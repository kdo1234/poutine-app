import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ViewStateSettings } from './ViewStateSettings'

describe('ViewStateSettings', () => {
  it('shows the View State heading and the reset button', () => {
    render(<ViewStateSettings onResetViewState={vi.fn()} />)
    expect(screen.getByRole('heading', { name: 'View State', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reset Tabs, Groups, and Menu' })).toBeInTheDocument()
  })
})
