import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DockListSelectionToggle, DockLoadMoreButton } from './DockListControls'

describe('DockListControls', () => {
  it('renders load more progress and calls the click handler', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(<DockLoadMoreButton shown={100} total={125} onClick={onClick} />)

    await user.click(screen.getByRole('button', { name: /load more/i }))

    expect(screen.getByText('100 / 125')).toBeInTheDocument()
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('takes its text from the list (a run history\'s "Show all")', () => {
    render(<DockLoadMoreButton shown={10} total={23} label="Show all" onClick={vi.fn()} />)
    expect(screen.getByRole('button', { name: /show all/i })).toBeInTheDocument()
  })

  it('shows selected count only when selection mode is enabled', () => {
    const { rerender } = render(<DockListSelectionToggle enabled={false} selectedCount={3} onToggle={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Select' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByText('3')).not.toBeInTheDocument()

    rerender(<DockListSelectionToggle enabled selectedCount={3} onToggle={vi.fn()} />)

    expect(screen.getByRole('button', { name: 'Select 3' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('3')).toBeInTheDocument()
  })

  it('selects every row on Cmd+A with focus on the panel but not a row, and leaves text fields alone', async () => {
    const user = userEvent.setup()
    const onSelectAll = vi.fn()
    render(
      <div data-panel-id="p1">
        <DockListSelectionToggle enabled onToggle={vi.fn()} onSelectAll={onSelectAll} />
        <input aria-label="Filter" />
        <div data-panel-id="p2"><button type="button">Elsewhere</button></div>
      </div>,
    )
    screen.getByRole('button', { name: 'Select' }).focus()
    await user.keyboard('{Meta>}a{/Meta}')
    expect(onSelectAll).toHaveBeenCalledTimes(1)
    await user.click(screen.getByLabelText('Filter'))
    await user.keyboard('{Meta>}a{/Meta}')
    expect(onSelectAll).toHaveBeenCalledTimes(1)
  })
})
