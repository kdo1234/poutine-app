import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { PanelIconButton } from './PanelIconButton'

describe('PanelIconButton', () => {
  it('uses the label for accessibility without rendering tooltips', () => {
    render(<PanelIconButton label="Save task">S</PanelIconButton>)

    const button = screen.getByRole('button', { name: 'Save task' })
    expect(button).not.toHaveAttribute('data-tooltip')
    expect(button).not.toHaveAttribute('title')
  })

  it('does not render a custom tooltip', () => {
    render(<PanelIconButton label="Delete task" title="Save before deleting.">D</PanelIconButton>)

    const button = screen.getByRole('button', { name: 'Delete task' })
    expect(button).not.toHaveAttribute('data-tooltip')
    expect(button).not.toHaveAttribute('title')
  })
})
