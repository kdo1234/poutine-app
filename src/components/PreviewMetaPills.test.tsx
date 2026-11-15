import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { MessageSquare } from 'lucide-react'
import { PreviewMetaPills } from './PreviewMetaPills'

describe('PreviewMetaPills', () => {
  it('renders list preview metadata as reusable chip items', () => {
    render(
      <PreviewMetaPills
        items={[
          { id: 'date', label: 'May 19, 2026', icon: <MessageSquare aria-hidden="true" /> },
          { id: 'count', label: '2 messages' },
        ]}
      />,
    )

    expect(screen.getByText('May 19, 2026')).toBeInTheDocument()
    expect(screen.getByText('May 19, 2026').closest('.preview-meta-pill')).toBeTruthy()
    expect(screen.getByText('2 messages').closest('.preview-meta-pill')).toHaveClass('is-default')
  })

  it('does not render empty metadata values', () => {
    const { container } = render(<PreviewMetaPills items={[{ id: 'empty', label: '' }]} />)

    expect(container.firstChild).toBeNull()
  })

  it('renders icon-only metadata with an accessible label', () => {
    render(<PreviewMetaPills items={[{ id: 'pinned', label: 'Pinned', icon: <MessageSquare aria-hidden="true" />, iconOnly: true }]} />)

    const pill = screen.getByLabelText('Pinned')
    expect(pill).toHaveClass('preview-meta-pill')
    expect(pill).toHaveTextContent('Pinned')
  })

  it('opens a person panel from a person metadata pill inside a row button, without nesting a button (FR66)', async () => {
    const user = userEvent.setup()
    const onOpenPerson = vi.fn()
    const onOpenRow = vi.fn()
    render(
      <button type="button" onClick={onOpenRow}>
        <PreviewMetaPills items={[{ id: 'person:alex', label: 'Alex B', personId: 'person_alex' }]} onOpenPerson={onOpenPerson} />
      </button>,
    )

    expect(screen.getAllByRole('button')).toHaveLength(1)
    await user.click(screen.getByTitle('Open Alex B'))

    expect(onOpenPerson).toHaveBeenCalledWith('person_alex')
    expect(onOpenRow).not.toHaveBeenCalled()
  })
})
