import { useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { ResolvedObjectReference } from '../domain/objectReferences'
import { MultiObjectReferenceInput, MultiReferenceInput, ObjectReferenceField, SingleReferenceInput } from './ObjectReferenceControls'
import { ObjectReferenceDisplay, ReferenceResultList } from './ObjectReferenceDisplay'

const taskRef: ResolvedObjectReference = { kind: 'task', id: 'task_ship', title: 'Ship', exists: true }
const otherTaskRef: ResolvedObjectReference = { kind: 'task', id: 'task_review', title: 'Review', exists: true }
const thirdTaskRef: ResolvedObjectReference = { kind: 'task', id: 'task_close', title: 'Close', exists: true }

function ControlledTasksReferenceInput({ onAdd }: { onAdd: (reference: ResolvedObjectReference) => void }) {
  const [query, setQuery] = useState('')
  return (
    <MultiObjectReferenceInput
      label="Tasks"
      kind="task"
      selectedReferences={[taskRef]}
      options={[taskRef, otherTaskRef]}
      query={query}
      onQueryChange={setQuery}
      onAdd={onAdd}
    />
  )
}

describe('ObjectReferenceControls', () => {
  it('renders a read-only display or open button from the same component', async () => {
    const user = userEvent.setup()
    const onOpen = vi.fn()
    render(<ObjectReferenceDisplay reference={taskRef} onOpen={onOpen} />)

    await user.click(screen.getByRole('button', { name: 'Open task Ship' }))

    expect(onOpen).toHaveBeenCalledWith(taskRef, 'new-group')
  })

  it('does not add a second Missing tag when the title is already Missing', () => {
    const { rerender } = render(<ObjectReferenceDisplay reference={{ kind: 'task', id: 'task_gone', title: 'Missing', exists: false }} />)
    expect(screen.getAllByText('Missing')).toHaveLength(1)
    expect(document.querySelector('small')).toBeNull()
    rerender(<ObjectReferenceDisplay reference={{ kind: 'task', id: 'task_gone', title: 'task_gone', exists: false }} />)
    expect(screen.getByText('Missing').tagName.toLowerCase()).toBe('small')
  })

  it('renders shared reference result rows', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<ReferenceResultList options={[taskRef]} onSelect={onSelect} />)

    await user.click(screen.getByRole('option', { name: /Ship/i }))

    expect(onSelect).toHaveBeenCalledWith(taskRef)
  })

  it('keeps picker row mouse down from stealing editor selection', () => {
    const onSelect = vi.fn()
    render(<ReferenceResultList options={[{ ...taskRef, title: 'Trim and deal beard' }]} onSelect={onSelect} />)

    const option = screen.getByRole('option', { name: /Trim and deal beard/i })
    const mouseDown = fireEvent.mouseDown(option)
    fireEvent.click(option)

    expect(mouseDown).toBe(false)
    expect(onSelect).toHaveBeenCalledWith({ ...taskRef, title: 'Trim and deal beard' })
  })

  it('renders a single reference input using shared picker behavior', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<SingleReferenceInput label="Task" value="" options={['Ship']} onChange={onChange} />)

    await user.type(screen.getByRole('combobox', { name: 'Task' }), 'S')

    expect(onChange).toHaveBeenCalledWith('S')
  })

  it('renders multiple reference chips with remove actions', async () => {
    const user = userEvent.setup()
    const onRemove = vi.fn()
    render(<MultiReferenceInput label="Tasks" kind="task" references={[taskRef]} onRemove={onRemove} />)

    await user.click(screen.getByRole('button', { name: 'Remove Ship' }))

    expect(onRemove).toHaveBeenCalledWith(taskRef)
  })

  it('renders unique selected objects inside the shared bordered set input', () => {
    render(
      <MultiObjectReferenceInput
        label="Tasks"
        kind="task"
        selectedReferences={[taskRef, { ...taskRef, title: 'Duplicate Ship' }, otherTaskRef]}
      />,
    )

    const input = screen.getByLabelText('Tasks', { selector: '.object-reference-set-input' })
    expect(input).toHaveClass('object-reference-set-input')
    expect(input).toHaveTextContent('Ship')
    expect(input).toHaveTextContent('Review')
    expect(screen.getAllByText(/Ship/)).toHaveLength(1)
    expect(input.querySelectorAll('.object-reference-set-icon')).toHaveLength(1)
    expect(input.querySelector('.object-reference-chip .object-reference-display svg')).not.toBeInTheDocument()
  })

  it('renders empty object sets with static placeholder text and a hidden picker input', async () => {
    const user = userEvent.setup()
    render(
      <MultiObjectReferenceInput
        label="Assignees"
        kind="person"
        selectedReferences={[]}
        options={[taskRef]}
        emptyLabel="Assignees"
        onAdd={vi.fn()}
      />,
    )

    const control = screen.getByLabelText('Assignees', { selector: '.object-reference-set-input' })
    expect(control).toHaveClass('is-empty')
    expect(control.querySelector('.object-reference-set-placeholder')).toHaveTextContent('Assignees')
    expect(screen.getByLabelText('Assignees', { selector: 'input' })).toHaveAttribute('placeholder', '')
    expect(screen.getByRole('button', { name: 'Add Assignees' })).toBeInTheDocument()

    expect(screen.queryByRole('option', { name: /Ship/i })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add Assignees' }))
    expect(screen.getByRole('option', { name: /Ship/i })).toBeInTheDocument()
  })

  it('calls onBlur when the picker input loses focus (the field-input contract)', async () => {
    const user = userEvent.setup()
    const onBlur = vi.fn()
    render(<MultiObjectReferenceInput label="Assignees" kind="person" selectedReferences={[]} options={[taskRef]} emptyLabel="Assignees" onAdd={vi.fn()} onBlur={onBlur} />)
    await user.click(screen.getByRole('button', { name: 'Add Assignees' }))
    const input = await screen.findByRole('combobox', { name: 'Assignees' })
    fireEvent.focus(input)
    fireEvent.blur(input)
    expect(onBlur).toHaveBeenCalledTimes(1)
  })

  // The collapsed query input is 0 × 0 and ignores taps until Add arms it; exposed, VoiceOver
  // landed on a 10 pt "Assignees" text field that opened nothing (iPhone accessibility audit).
  it('keeps the collapsed picker input out of the accessibility tree and tab order until Add arms it', async () => {
    const user = userEvent.setup()
    render(
      <MultiObjectReferenceInput label="Assignees" kind="person" selectedReferences={[]} options={[taskRef]} emptyLabel="Assignees" onAdd={vi.fn()} />,
    )

    const input = screen.getByLabelText('Assignees', { selector: 'input' })
    expect(screen.queryByRole('combobox', { name: 'Assignees' })).not.toBeInTheDocument()
    expect(input).toHaveAttribute('tabindex', '-1')

    await user.click(screen.getByRole('button', { name: 'Add Assignees' }))
    const armed = await screen.findByRole('combobox', { name: 'Assignees' })
    expect(armed).toBe(input)
    expect(armed).not.toHaveAttribute('tabindex')
    // Typing goes into the chooser's own visible search field, which takes focus.
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Search Assignees' })).toHaveFocus())
  })

  // "Assign to a team" was drawn but hidden from VoiceOver (the audit's "Potentially
  // inaccessible text"): a placeholder must be in the tree, also one that repeats the label (Assignees:
  // the audit saw it on screen and not in the tree).
  it('exposes an empty placeholder in the accessibility tree, also one that repeats the label', () => {
    const { unmount } = render(
      <MultiObjectReferenceInput label="Teams" kind="team" selectedReferences={[]} options={[]} emptyLabel="Assign to a team" onAdd={vi.fn()} />,
    )
    expect(screen.getByText('Assign to a team')).not.toHaveAttribute('aria-hidden')
    unmount()
    render(<MultiObjectReferenceInput label="Assignees" kind="person" selectedReferences={[]} options={[]} emptyLabel="Assignees" onAdd={vi.fn()} />)
    expect(screen.getByText('Assignees', { selector: '.object-reference-set-placeholder' })).not.toHaveAttribute('aria-hidden')
  })

  // The team field drew no icon while empty: the icon came from the first chip or option.
  it('draws the kind icon of an empty set with no options, inside the shared field chrome', () => {
    render(<MultiObjectReferenceInput label="Teams" kind="team" selectedReferences={[]} options={[]} emptyLabel="Assign to a team" error="No team" onAdd={vi.fn()} />)
    const control = screen.getByLabelText('Teams', { selector: '.object-reference-set-input' })
    expect(control.querySelector('.object-reference-set-icon svg')).toBeInTheDocument()
    expect(control).toHaveClass('field-control', 'is-invalid')
  })

  it('renders updated selected object titles from resolved references', () => {
    const { rerender } = render(
      <MultiObjectReferenceInput
        label="Tasks"
        kind="task"
        selectedReferences={[taskRef]}
      />,
    )

    expect(screen.getByText('Ship')).toBeInTheDocument()

    rerender(
      <MultiObjectReferenceInput
        label="Tasks"
        kind="task"
        selectedReferences={[{ ...taskRef, title: 'Ship faster' }]}
      />,
    )

    expect(screen.getByText('Ship faster')).toBeInTheDocument()
    expect(screen.queryByText('Ship')).not.toBeInTheDocument()
  })

  it('adds unselected object options and filters already-selected objects', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn()

    render(<ControlledTasksReferenceInput onAdd={onAdd} />)

    await user.click(screen.getByRole('button', { name: 'Add Tasks' }))

    expect(screen.queryByRole('option', { name: /Ship/i })).not.toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: /Review/i }))

    expect(onAdd).toHaveBeenCalledWith(otherTaskRef)
  })

  it('opens the repeated-add picker from the trailing plus button', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn()

    render(<ControlledTasksReferenceInput onAdd={onAdd} />)

    expect(screen.queryByRole('option', { name: /Review/i })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add Tasks' }))
    await user.click(screen.getByRole('option', { name: /Review/i }))

    expect(onAdd).toHaveBeenCalledWith(otherTaskRef)
  })

  it('does not write title-length width estimates when the picker opens', async () => {
    const user = userEvent.setup()
    render(
      <MultiObjectReferenceInput
        label="Tasks"
        kind="task"
        selectedReferences={[taskRef]}
        options={[taskRef, otherTaskRef]}
        query=""
        onQueryChange={vi.fn()}
        onAdd={vi.fn()}
      />,
    )

    const maybeField = screen.getByLabelText('Tasks', { selector: '.object-reference-set-input' }).closest('.object-reference-field')
    expect(maybeField).not.toBeNull()
    const field = maybeField as HTMLElement
    const widthBeforeOpen = field.getAttribute('style')
    expect(widthBeforeOpen ?? '').not.toContain('--object-reference-label-width')
    expect(widthBeforeOpen ?? '').not.toContain('--object-reference-chip-width')

    await user.click(screen.getByRole('button', { name: 'Add Tasks' }))

    expect(field.getAttribute('style') ?? '').not.toContain('--object-reference-label-width')
    expect(field.getAttribute('style') ?? '').not.toContain('--object-reference-chip-width')
  })

  it('does not derive selected-set width from stored title character counts', () => {
    render(
      <MultiObjectReferenceInput
        label="Assignees"
        kind="person"
        selectedReferences={[
          { kind: 'person', id: 'person_morgan', title: 'Morgan', exists: true },
          { kind: 'person', id: 'person_taylor_e', title: 'Taylor E', exists: true },
          { kind: 'person', id: 'person_pat_t', title: 'Pat T', exists: true },
          { kind: 'person', id: 'person_alex_b', title: 'Alex B', exists: true },
        ]}
        options={[{ kind: 'person', id: 'person_other', title: 'Other', exists: true }]}
        onAdd={vi.fn()}
      />,
    )

    const field = screen.getByLabelText('Assignees', { selector: '.object-reference-set-input' }).closest('.object-reference-field')

    expect(field?.getAttribute('style') ?? '').not.toContain('--object-reference-label-width')
    expect(field?.getAttribute('style') ?? '').not.toContain('--object-reference-chip-width')
  })

  it('does not open the object picker from the hidden input when selected pills exist', async () => {
    const user = userEvent.setup()
    render(
      <MultiObjectReferenceInput
        label="Tasks"
        kind="task"
        selectedReferences={[taskRef]}
        options={[taskRef, otherTaskRef]}
        query=""
        onQueryChange={vi.fn()}
        onAdd={vi.fn()}
      />,
    )

    await user.click(screen.getByLabelText('Tasks', { selector: 'input' }))
    expect(screen.queryByRole('option', { name: /Review/i })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Add Tasks' }))
    expect(screen.getByRole('option', { name: /Review/i })).toBeInTheDocument()
  })

  it('keeps the picker open so multiple objects can be added by repeated selection', async () => {
    const user = userEvent.setup()
    function ControlledInput() {
      const [query, setQuery] = useState('')
      const [selected, setSelected] = useState<ResolvedObjectReference[]>([taskRef])
      return (
        <MultiObjectReferenceInput
          label="Tasks"
          kind="task"
          selectedReferences={selected}
          options={[taskRef, otherTaskRef, thirdTaskRef]}
          query={query}
          onQueryChange={setQuery}
          onAdd={(reference) => setSelected((current) => [...current, reference])}
        />
      )
    }

    render(<ControlledInput />)

    await user.click(screen.getByRole('button', { name: 'Add Tasks' }))
    // The chooser's own search field (the chip set's typing field is collapsed): focus comes back to it.
    const input = await screen.findByRole('combobox', { name: 'Search Tasks' }) as HTMLInputElement
    await user.click(screen.getByRole('option', { name: /Review/i }))

    await waitFor(() => expect(input).toHaveFocus())
    expect(input).toHaveValue('')
    expect(screen.queryByRole('option', { name: /Review/i })).not.toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: /Close/i }))

    expect(screen.getByText('Review')).toBeInTheDocument()
    expect(screen.getByText('Close')).toBeInTheDocument()
    await waitFor(() => expect(input).toHaveFocus())
  })

  it('shows the filter in the chooser\'s own search field on the Mac, and clears it after a pick', async () => {
    const user = userEvent.setup()
    const onQueryChange = vi.fn()
    function ControlledInput() {
      const [query, setQuery] = useState('')
      const [selected, setSelected] = useState<ResolvedObjectReference[]>([taskRef])
      return (
        <MultiObjectReferenceInput
          label="Tasks"
          kind="task"
          selectedReferences={selected}
          options={[taskRef, otherTaskRef, thirdTaskRef]}
          query={query}
          onQueryChange={(next) => { onQueryChange(next); setQuery(next) }}
          onAdd={(reference) => setSelected((current) => [...current, reference])}
        />
      )
    }
    render(<ControlledInput />)

    await user.click(screen.getByRole('button', { name: 'Add Tasks' }))
    const search = await screen.findByRole('combobox', { name: 'Search Tasks' })
    await waitFor(() => expect(search).toHaveFocus())
    expect(search.closest('.reference-picker-popover')).not.toBeNull()

    await user.type(search, 'Rev')
    expect(search).toHaveValue('Rev')
    expect(screen.queryByRole('option', { name: /Close/i })).not.toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: /Review/i }))

    // A multi-select chooser stays open for the next pick, with the filter cleared.
    expect(onQueryChange).toHaveBeenLastCalledWith('')
    await waitFor(() => expect(search).toHaveValue(''))
    expect(screen.getByRole('option', { name: /Close/i })).toBeInTheDocument()
  })

  it('holds the field message back while the chooser is open: its typed text is a filter', async () => {
    const user = userEvent.setup()
    render(
      <MultiObjectReferenceInput label="Assignees" kind="person" selectedReferences={[taskRef]} options={[taskRef, otherTaskRef]} query="Ri" error="Pick a person from the list for &quot;Ri&quot;." onAdd={vi.fn()} />,
    )
    expect(screen.getByText(/Pick a person from the list/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Add Assignees' }))
    await screen.findByRole('combobox', { name: 'Search Assignees' })
    expect(screen.queryByText(/Pick a person from the list/)).not.toBeInTheDocument()
  })

  it('removes selected object pills through their own remove buttons', async () => {
    const user = userEvent.setup()
    const onRemove = vi.fn()
    render(
      <MultiObjectReferenceInput
        label="Tasks"
        kind="task"
        selectedReferences={[taskRef, otherTaskRef]}
        onRemove={onRemove}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Remove Review' }))

    expect(onRemove).toHaveBeenCalledWith(otherTaskRef)
  })

  it('derives object reference field ID prefixes from generated schema metadata', async () => {
    const user = userEvent.setup()
    function ControlledField() {
      const [value, setValue] = useState('')
      return <ObjectReferenceField kind="project" label="Project" value={value} options={['Launch', 'project_launch']} onChange={setValue} />
    }

    render(<ControlledField />)

    const input = screen.getByRole('combobox', { name: 'Project' })
    await user.click(input)
    expect(screen.getByRole('option', { name: 'Launch' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'project_launch' })).not.toBeInTheDocument()

    await user.type(input, 'project_')
    expect(screen.getByRole('option', { name: 'project_launch' })).toBeInTheDocument()
  })
})
