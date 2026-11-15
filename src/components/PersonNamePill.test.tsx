import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { PersonNamePill } from './PersonNamePill'

describe('PersonNamePill', () => {
  it('is part of the row button it sits in: no nested <button>, and React reports no nesting error (FR66)', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    render(
      <button type="button">
        <PersonNamePill label="Alex Rivera" personId="person_alex_rivera" className="preview-meta-pill" onOpenPerson={vi.fn()} />
      </button>,
    )
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(screen.getByTitle('Open Alex Rivera')).toHaveClass('person-pill-button')
    expect(errors.mock.calls.flat().join(' ')).not.toMatch(/cannot be a descendant of|cannot contain a nested/)
    errors.mockRestore()
  })

  it('opens the person on a plain click anywhere on the pill, not only the small arrow icon', async () => {
    const user = userEvent.setup()
    const onOpenPerson = vi.fn()
    render(
      <PersonNamePill
        label="Alex Rivera"
        personId="person_alex_rivera"
        className="preview-meta-pill"
        onOpenPerson={onOpenPerson}
      />,
    )

    await user.click(screen.getByText('Alex Rivera'))
    expect(onOpenPerson).toHaveBeenCalledWith('person_alex_rivera')
  })

  it('draws its hover arrow over its own trailing edge, not under the pill over the next row', () => {
    render(
      <PersonNamePill
        label="Alex Rivera"
        personId="person_alex_rivera"
        className="preview-meta-pill"
        onOpenPerson={vi.fn()}
      />,
    )

    const control = screen.getByTitle('Open Alex Rivera')
    expect(control.querySelector('.person-pill-open-button')).toHaveClass('hover-action-layer', 'hover-action-overlay-end')
  })

  it('does not bubble its click into a clickable ancestor row (rows open their own object on click)', async () => {
    const user = userEvent.setup()
    const onOpenPerson = vi.fn()
    const onOpenRow = vi.fn()
    render(
      <div onClick={onOpenRow}>
        <PersonNamePill
          label="Alex Rivera"
          personId="person_alex_rivera"
          className="preview-meta-pill"
          onOpenPerson={onOpenPerson}
        />
      </div>,
    )

    await user.click(screen.getByTitle('Open Alex Rivera'))
    expect(onOpenPerson).toHaveBeenCalledWith('person_alex_rivera')
    expect(onOpenRow).not.toHaveBeenCalled()
  })

  it('renders as plain, non-interactive text when there is nothing to open', () => {
    render(<PersonNamePill label="Unassigned" className="preview-meta-pill" />)

    expect(screen.getByText('Unassigned')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})
