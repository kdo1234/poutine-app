import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { InlineIconButton } from './InlineIconButton'

describe('InlineIconButton', () => {
  it('uses the aria label without rendering tooltips', () => {
    render(<InlineIconButton aria-label="Open person">O</InlineIconButton>)

    const button = screen.getByRole('button', { name: 'Open person' })
    expect(button).not.toHaveAttribute('data-tooltip')
    expect(button).not.toHaveAttribute('title')
  })

  it('does not render a custom tooltip', () => {
    render(<InlineIconButton aria-label="Delete task" title="Save before deleting.">D</InlineIconButton>)

    const button = screen.getByRole('button', { name: 'Delete task' })
    expect(button).not.toHaveAttribute('data-tooltip')
    expect(button).not.toHaveAttribute('title')
  })
})
