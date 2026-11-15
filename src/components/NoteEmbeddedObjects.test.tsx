import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { NoteEmbeddedObjectsModel } from '../app/noteEmbeddedObjects'
import { NoteEmbeddedObjectsRail, NoteEmbeddedObjectsToggle } from './NoteEmbeddedObjects'

const model: NoteEmbeddedObjectsModel = {
  byBlockKey: {
    'block:1:1:0': [
      { kind: 'task', id: 'task_one', title: 'Review launch', subtitle: 'Task', source: 'embedded', blockKey: 'block:1:1:0', occurrenceIndex: 0 },
    ],
  },
  metadataItems: [
    { kind: 'project', id: 'project_one', title: 'Alpha', subtitle: 'Project', source: 'metadata', occurrenceIndex: 1 },
  ],
  totalCount: 2,
}

describe('NoteEmbeddedObjects', () => {
  it('renders an embedded links toggle', async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    render(<NoteEmbeddedObjectsToggle count={2} pressed={false} onToggle={onToggle} />)

    const toggle = screen.getByRole('button', { name: /show embedded links/i })
    expect(toggle).toHaveTextContent('2')
    await user.click(toggle)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('renders metadata and block-aligned embedded links', async () => {
    const user = userEvent.setup()
    const onOpenObject = vi.fn()
    render(<NoteEmbeddedObjectsRail model={model} onOpenObject={onOpenObject} />)

    const metadata = screen.getByRole('region', { name: /note metadata links/i })
    expect(within(metadata).getByRole('button', { name: /alpha/i })).toBeInTheDocument()

    const rail = screen.getByRole('complementary', { name: /embedded links by markdown block/i })
    await user.click(within(rail).getByRole('button', { name: /review launch/i }))
    expect(onOpenObject).toHaveBeenCalledWith({ kind: 'task', id: 'task_one', mode: 'new-group' })
  })
})
