import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ActionIconButton } from './ActionIconButton'

describe('ActionIconButton', () => {
  it('uses the label for accessibility without rendering tooltips', () => {
    render(<ActionIconButton label="Open task">O</ActionIconButton>)

    const button = screen.getByRole('button', { name: 'Open task' })
    expect(button).toHaveClass('field-inline-icon-button')
    expect(button).not.toHaveAttribute('data-tooltip')
    expect(button).not.toHaveAttribute('title')
  })

  it('supports panel styling without rendering custom tooltip text', () => {
    render(<ActionIconButton label="Show task history" tooltip="Git history" variant="panel">H</ActionIconButton>)

    const button = screen.getByRole('button', { name: 'Show task history' })
    expect(button).toHaveClass('panel-raw-button')
    expect(button).not.toHaveAttribute('data-tooltip')
    expect(button).not.toHaveAttribute('title')
  })

  it('does not render native title tooltip mode', () => {
    render(<ActionIconButton label="Copy ID" instantTooltip={false}>#</ActionIconButton>)

    const button = screen.getByRole('button', { name: 'Copy ID' })
    expect(button).not.toHaveAttribute('title')
    expect(button).not.toHaveAttribute('data-tooltip')
  })

  it('preserves disabled and click behavior', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(<ActionIconButton label="Delete task" disabled onClick={onClick}>D</ActionIconButton>)

    await user.click(screen.getByRole('button', { name: 'Delete task' }))

    expect(onClick).not.toHaveBeenCalled()
  })
})
