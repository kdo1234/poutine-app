import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CalendarDays } from 'lucide-react'
import { describe, expect, it, vi } from 'vitest'
import { ObjectPreviewContent } from './ObjectList'

describe('ObjectPreviewContent', () => {
  it('renders one pill per labelled pill-model item, in order, instead of the plain meta', () => {
    render(
      <ObjectPreviewContent
        item={{
          title: 'Renew certificate',
          meta: 'Plain fallback',
          metaItems: [
            { id: 'status', label: 'Open', tone: 'success', className: 'preview-pill-status is-open' },
            { id: 'due', label: 'May 20', icon: <CalendarDays size={12} aria-hidden="true" /> },
            { id: 'empty', label: '' },
            { id: 'subtasks', label: '1 subtask' },
          ],
        }}
      />,
    )

    expect(screen.getByText('Renew certificate')).toBeInTheDocument()
    expect(screen.queryByText('Plain fallback')).toBeNull()
    const pills = screen.getByText('Open').parentElement as HTMLElement
    expect(Array.from(pills.children, (pill) => pill.textContent)).toEqual(['Open', 'May 20', '1 subtask'])
    // The model's tone and className reach the pill.
    expect(screen.getByText('Open')).toHaveClass('is-success', 'preview-pill-status', 'is-open')
  })

  it('an archived row shows the Archived badge first', () => {
    render(<ObjectPreviewContent item={{ title: 'Old', metaItems: [{ id: 'due', label: 'May 20' }], contextMenuState: { saved: true, archived: true } }} />)

    const pills = screen.getByText('Archived').parentElement as HTMLElement
    expect(Array.from(pills.children, (pill) => pill.textContent)).toEqual(['Archived', 'May 20'])
  })

  it('an unarchived row has none', () => {
    render(<ObjectPreviewContent item={{ title: 'Fresh', metaItems: [{ id: 'due', label: 'May 20' }], contextMenuState: { saved: true, archived: false } }} />)

    const pills = screen.getByText('May 20').parentElement as HTMLElement
    expect(Array.from(pills.children, (pill) => pill.textContent)).toEqual(['May 20'])
  })

  it('falls back to the plain meta when the pill model is empty', () => {
    render(<ObjectPreviewContent item={{ title: 'Plain note', meta: 'Updated today', metaItems: [] }} />)

    expect(screen.getByText('Updated today')).toBeInTheDocument()
  })

  it('renders the row context line under its title (A9)', () => {
    render(<ObjectPreviewContent item={{ title: 'Design', meta: '', context: 'Acme \u203a Website' }} />)

    expect(screen.getByText('Acme \u203a Website')).toHaveClass('dock-row-context')
  })

  it('renders the stored excerpt as one muted line under the title (PF2)', () => {
    render(<ObjectPreviewContent item={{ title: 'Design', excerpt: 'Draft the launch plan' }} />)

    expect(screen.getByText('Draft the launch plan')).toHaveClass('dock-row-excerpt')
  })

  it('renders plain fallback metadata when no pill model is supplied', () => {
    render(<ObjectPreviewContent item={{ title: 'Plain note', meta: 'Updated today' }} />)

    expect(screen.getByText('Plain note')).toBeInTheDocument()
    expect(screen.getByText('Updated today')).toBeInTheDocument()
  })

  it('opens person references from metadata pills', async () => {
    const user = userEvent.setup()
    const onOpenPerson = vi.fn()
    render(
      <ObjectPreviewContent
        item={{ title: 'Assigned task', metaItems: [{ id: 'person:alex', label: 'Alex B', personId: 'person_alex' }] }}
        onOpenPerson={onOpenPerson}
      />,
    )

    await user.click(screen.getByTitle('Open Alex B'))

    expect(onOpenPerson).toHaveBeenCalledWith('person_alex')
  })
})
