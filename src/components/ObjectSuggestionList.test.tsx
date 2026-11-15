import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ObjectSuggestionList } from './ObjectSuggestionList'

describe('ObjectSuggestionList', () => {
  const suggestion = {
    title: 'Review launch plan',
    assignees: ['person_alex'],
    dueDate: '2026-05-22',
    urgent: false,
  }

  it('edits title, due date, urgency, and assignees as structured controls', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <ObjectSuggestionList
        suggestions={[suggestion]}
        assigneeSearch={() => [
          { kind: 'person' as const, id: 'person_alex', title: 'Alex B', exists: true },
          { kind: 'person' as const, id: 'person_susie', title: 'Susie Q', exists: true },
          { kind: 'person' as const, id: 'person_susie2', title: 'Susie Q', exists: true },
        ]}
        assigneeLabel={(id) => id === 'person_alex' ? 'Alex B' : id}
        onChange={onChange}
        onCreate={vi.fn()}
        onRemove={vi.fn()}
      />,
    )

    fireEvent.change(screen.getByRole('textbox', { name: 'Task suggestion 1 title' }), { target: { value: 'Update launch plan' } })
    fireEvent.change(screen.getByLabelText('Task suggestion 1 due date'), { target: { value: '2026-05-23' } })
    await user.click(screen.getByRole('button', { name: 'Add Task suggestion 1 assignees' }))
    // Two people share a name: each is its own option, told apart by id, and the pick adds that id (KIND-3).
    expect(await screen.findByRole('option', { name: 'Susie Q · person_susie' })).toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: 'Susie Q · person_susie2' }))
    await user.click(screen.getByRole('checkbox', { name: 'Task suggestion 1 urgent' }))

    expect(screen.queryByText('Urgent')).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Task suggestion 1 title' })).toHaveAttribute('placeholder', 'Task title')
    expect(onChange).toHaveBeenCalledWith(0, expect.objectContaining({ title: 'Update launch plan' }))
    expect(onChange).toHaveBeenCalledWith(0, expect.objectContaining({ dueDate: '2026-05-23' }))
    expect(onChange).toHaveBeenCalledWith(0, expect.objectContaining({ assignees: ['person_alex', 'person_susie2'] }))
    expect(onChange).toHaveBeenCalledWith(0, expect.objectContaining({ urgent: true }))
  })

  it('shows the task suggestion YAML in an info popover', async () => {
    const user = userEvent.setup()
    render(
      <ObjectSuggestionList
        suggestions={[suggestion]}
        onChange={vi.fn()}
        onCreate={vi.fn()}
        onRemove={vi.fn()}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Show Suggestion 1 (raw)' }))

    const popover = screen.getByRole('dialog', { name: 'Suggestion 1 (raw)' })
    expect(popover).toHaveTextContent('title: Review launch plan')
    expect(popover).toHaveTextContent('person_alex')
    await waitFor(() => expect(popover).toHaveStyle({ maxWidth: '420px' }))
  })

  it('creates or removes a suggestion from row actions', async () => {
    const user = userEvent.setup()
    const onCreate = vi.fn()
    const onRemove = vi.fn()
    render(
      <ObjectSuggestionList
        suggestions={[suggestion]}
        onChange={vi.fn()}
        onCreate={onCreate}
        onRemove={onRemove}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Create task from suggestion 1' }))
    await user.click(screen.getByRole('button', { name: 'Remove task suggestion 1' }))

    expect(onCreate).toHaveBeenCalledWith(0, suggestion)
    expect(onRemove).toHaveBeenCalledWith(0)
  })

  it('blurs single-line suggestion inputs when Enter is pressed', async () => {
    const user = userEvent.setup()
    render(
      <ObjectSuggestionList
        suggestions={[suggestion]}
        onChange={vi.fn()}
        onCreate={vi.fn()}
        onRemove={vi.fn()}
      />,
    )

    const title = screen.getByRole('textbox', { name: 'Task suggestion 1 title' })
    await user.click(title)
    await user.keyboard('{Enter}')

    expect(title).not.toHaveFocus()
  })

  it('shows an empty state when there are no suggestions', () => {
    render(
      <ObjectSuggestionList
        suggestions={[]}
        onChange={vi.fn()}
        onCreate={vi.fn()}
        onRemove={vi.fn()}
      />,
    )

    expect(screen.getByLabelText('Task Suggestions')).toBeInTheDocument()
    expect(screen.getByText('No suggestions')).toHaveClass('dock-empty')
  })
})
