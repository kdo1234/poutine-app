import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { AlignedLinkedObjectsRail, LinkedObjectsSummary, LinkedObjectsToggle } from './LinkedObjects'

const items = [
  { kind: 'note' as const, id: 'note_one', title: 'Source note', subtitle: 'Note' },
  { kind: 'task' as const, id: 'task_one', title: 'Source task', subtitle: 'Task' },
]

describe('LinkedObjects', () => {
  it('renders toggle count and selected state', async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    render(<LinkedObjectsToggle count={2} pressed={false} onToggle={onToggle} />)

    const toggle = screen.getByRole('button', { name: 'Show 2 linked objects' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(toggle).toHaveTextContent('2')
    await user.click(toggle)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('renders summary chips and opens objects', async () => {
    const user = userEvent.setup()
    const onOpenObject = vi.fn()
    render(<LinkedObjectsSummary items={items} ariaLabel="Linked objects" onOpenObject={onOpenObject} />)

    const summary = screen.getByRole('region', { name: /linked objects/i })
    await user.click(within(summary).getByRole('button', { name: /source task/i }))
    expect(onOpenObject).toHaveBeenCalledWith({ kind: 'task', id: 'task_one', mode: 'new-group' })
  })

  it('renders aligned rail groups', async () => {
    const user = userEvent.setup()
    const onOpenObject = vi.fn()
    render(
      <AlignedLinkedObjectsRail
        ariaLabel="Embedded links"
        mode="markdown-block"
        groups={[{ key: 'block:1:1:0', label: 'Block 1', items }]}
        onOpenObject={onOpenObject}
      />,
    )

    const rail = screen.getByRole('complementary', { name: /embedded links/i })
    expect(rail).toHaveAttribute('data-mode', 'markdown-block')
    await user.click(within(rail).getByRole('button', { name: /source note/i }))
    expect(onOpenObject).toHaveBeenCalledWith({ kind: 'note', id: 'note_one', mode: 'new-group' })
  })
})
