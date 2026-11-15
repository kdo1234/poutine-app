import { useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DeviceClassContext } from '../app/deviceClassContext'
import { DynamicPickerInput } from './DynamicPickerInput'

type MobilePickerFixtureProps = {
  label?: string
  options?: string[]
  menuAction?: { label: string; onSelect: (value: string, input: HTMLInputElement) => void }
  onChange?: (value: string) => void
}

function MobilePickerFixture({
  label = 'Assignees',
  options = ['Riley Example'],
  menuAction,
  onChange = vi.fn(),
}: MobilePickerFixtureProps) {
  return (
    <DeviceClassContext.Provider value="iphone">
      <DynamicPickerInput
        aria-label={label}
        value=""
        options={options}
        menuAction={menuAction}
        onChange={onChange}
      />
    </DeviceClassContext.Provider>
  )
}

function MobileControlledPicker({
  label = 'Assignees',
  options = ['Riley Example (Me)', 'Taylor Example'],
}: Pick<MobilePickerFixtureProps, 'label' | 'options'>) {
  const [value, setValue] = useState('')
  return (
    <DeviceClassContext.Provider value="iphone">
      <DynamicPickerInput
        aria-label={label}
        value={value}
        options={options}
        onChange={setValue}
      />
    </DeviceClassContext.Provider>
  )
}

function swipeMobilePicker(picker: HTMLElement, startY: number, endY: number) {
  fireEvent.pointerDown(picker, { pointerId: 1, isPrimary: true, clientX: 40, clientY: startY })
  fireEvent.pointerMove(picker, { pointerId: 1, isPrimary: true, clientX: 42, clientY: endY })
  fireEvent.pointerUp(picker, { pointerId: 1, isPrimary: true, clientX: 42, clientY: endY })
}

describe('DynamicPickerInput', () => {
  it('shows matching options and selects one', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const onOptionSelect = vi.fn()
    render(
      <DynamicPickerInput
        aria-label="Project"
        value=""
        options={['Project Alpha', 'Project Beta']}
        onChange={onChange}
        onOptionSelect={onOptionSelect}
      />,
    )

    await user.click(screen.getByRole('combobox', { name: 'Project' }))
    await user.click(screen.getByRole('option', { name: 'Project Alpha' }))

    expect(onChange).toHaveBeenCalledWith('Project Alpha')
    expect(onOptionSelect).toHaveBeenCalledWith('Project Alpha', expect.any(HTMLInputElement))
    expect(screen.getByRole('combobox', { name: 'Project' })).not.toHaveFocus()
  })

  it('can keep the picker open and focused after selecting an option', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const onOptionSelect = vi.fn()
    render(
      <DynamicPickerInput
        aria-label="Project"
        value=""
        options={['Project Alpha', 'Project Beta']}
        keepOpenOnSelect
        onChange={onChange}
        onOptionSelect={onOptionSelect}
      />,
    )

    const input = screen.getByRole('combobox', { name: 'Project' })
    await user.click(input)
    await user.click(screen.getByRole('option', { name: 'Project Alpha' }))

    expect(onOptionSelect).toHaveBeenCalledWith('Project Alpha', expect.any(HTMLInputElement))
    expect(onChange).toHaveBeenLastCalledWith('')
    expect(screen.getByRole('option', { name: 'Project Beta' })).toBeInTheDocument()
    await waitFor(() => expect(input).toHaveFocus())
  })

  it('keeps a reference picker open after a pick: reports the reference, empties the field and refocuses it', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const onReferencePick = vi.fn()
    const alpha = { kind: 'project' as const, id: 'project_alpha', title: 'Project Alpha', exists: true }
    const beta = { kind: 'project' as const, id: 'project_beta', title: 'Project Beta', exists: true }
    render(<DynamicPickerInput aria-label="Project" value="" references={[alpha, beta]} keepOpenOnSelect onChange={onChange} onReferencePick={onReferencePick} />)

    const input = screen.getByRole('combobox', { name: 'Project' })
    await user.click(input)
    await user.click(screen.getByRole('option', { name: 'Project Alpha' }))

    expect(onReferencePick).toHaveBeenCalledTimes(1)
    expect(onReferencePick).toHaveBeenCalledWith(alpha)
    expect(onChange).toHaveBeenLastCalledWith('')
    expect(screen.getByRole('option', { name: 'Project Beta' })).toBeInTheDocument()
    await waitFor(() => expect(input).toHaveFocus())
  })

  it('searches inside the menu on desktop with searchInMenu, and keeps the typed text in sync', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<DynamicPickerInput aria-label="Project" value="" options={['Project Alpha']} searchInMenu onChange={onChange} />)

    await user.click(screen.getByRole('combobox', { name: 'Project' }))
    const search = await screen.findByRole('combobox', { name: 'Search Project' })
    await user.type(search, 'A')

    expect(onChange).toHaveBeenLastCalledWith('A')
  })

  it('uses the accessible label as a default placeholder', () => {
    render(
      <DynamicPickerInput
        aria-label="Project"
        value=""
        options={['Project Alpha']}
        onChange={vi.fn()}
      />,
    )

    expect(screen.getByRole('combobox', { name: 'Project' })).toHaveAttribute('placeholder', 'Project')
  })

  it('marks empty inputs for placeholder icon styling', () => {
    const { rerender } = render(
      <DynamicPickerInput
        aria-label="Project"
        value=""
        options={['Project Alpha']}
        onChange={vi.fn()}
      />,
    )

    expect(screen.getByRole('combobox', { name: 'Project' })).toHaveAttribute('data-empty', 'true')

    rerender(
      <DynamicPickerInput
        aria-label="Project"
        value="Project Alpha"
        options={['Project Alpha']}
        onChange={vi.fn()}
      />,
    )

    expect(screen.getByRole('combobox', { name: 'Project' })).not.toHaveAttribute('data-empty')
  })

  it('shows a disabled no matches option when filtered options are empty', async () => {
    const user = userEvent.setup()
    render(
      <DynamicPickerInput
        aria-label="Project"
        value="Missing"
        options={['Project Alpha']}
        onChange={vi.fn()}
      />,
    )

    await user.click(screen.getByRole('combobox', { name: 'Project' }))

    expect(screen.getByRole('option', { name: 'No matches' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.queryByRole('button', { name: 'No matches' })).not.toBeInTheDocument()
  })

  it('hides objectId options unless the query starts with a objectId prefix', async () => {
    const user = userEvent.setup()
    function ControlledPicker() {
      const [value, setValue] = useState('')
      return (
        <DynamicPickerInput
          aria-label="Person"
          value={value}
          options={['Alex B', 'person_alex_b']}
          idPrefixes={['person_']}
          onChange={setValue}
        />
      )
    }
    render(<ControlledPicker />)

    const input = screen.getByRole('combobox', { name: 'Person' })
    await user.click(input)
    expect(screen.getByRole('option', { name: 'Alex B' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'person_alex_b' })).not.toBeInTheDocument()

    await user.type(input, 'person_')
    expect(screen.getByRole('option', { name: 'person_alex_b' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Alex B' })).not.toBeInTheDocument()
  })

  it('matches the current person display option by name or me alias', async () => {
    const user = userEvent.setup()
    function ControlledPicker() {
      const [value, setValue] = useState('')
      return (
        <DynamicPickerInput
          aria-label="Assignees"
          value={value}
          options={['Riley Example (Me)', 'Taylor Example']}
          onChange={setValue}
        />
      )
    }
    render(<ControlledPicker />)

    const input = screen.getByRole('combobox', { name: 'Assignees' })
    await user.click(input)
    await user.type(input, 'me')
    expect(screen.getByRole('option', { name: 'Riley Example (Me)' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Taylor Example' })).not.toBeInTheDocument()

    await user.clear(input)
    await user.type(input, 'Riley')
    expect(screen.getByRole('option', { name: 'Riley Example (Me)' })).toBeInTheDocument()
  })

  it('ports desktop picker popovers outside clipping containers', async () => {
    const user = userEvent.setup()
    render(
      <div className="app-shell" data-testid="app-shell">
        <div data-testid="clipping-container" style={{ overflow: 'hidden', height: 32 }}>
          <DynamicPickerInput
            aria-label="Owner"
            value=""
            options={['Alex B', 'Morgan']}
            menuAction={{ label: 'Add person', onSelect: vi.fn() }}
            onChange={vi.fn()}
          />
        </div>
      </div>,
    )

    await user.click(screen.getByRole('combobox', { name: 'Owner' }))
    const picker = document.querySelector('.reference-picker-popover')

    expect(picker).toBeInTheDocument()
    expect(picker?.parentElement).toBe(screen.getByTestId('app-shell'))
    expect(screen.getByTestId('clipping-container')).not.toContainElement(picker as HTMLElement)
  })

  it('matches the current person display option in the mobile picker sheet', async () => {
    const user = userEvent.setup()
    render(<MobileControlledPicker />)

    await user.click(screen.getByRole('combobox', { name: 'Assignees' }))
    const sheetSearch = await screen.findByRole('combobox', { name: 'Search Assignees' })
    await waitFor(() => expect(sheetSearch).toHaveFocus())
    await user.type(sheetSearch, 'me')

    expect(screen.getByRole('option', { name: 'Riley Example (Me)' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Taylor Example' })).not.toBeInTheDocument()

    await user.clear(sheetSearch)
    await user.type(sheetSearch, 'Riley')
    expect(screen.getByRole('option', { name: 'Riley Example (Me)' })).toBeInTheDocument()
  })

  it('blurs the input when Enter is pressed', async () => {
    const user = userEvent.setup()
    render(
      <DynamicPickerInput
        aria-label="Project"
        value="Project Alpha"
        options={['Project Alpha']}
        onChange={vi.fn()}
      />,
    )

    const input = screen.getByRole('combobox', { name: 'Project' })
    await user.click(input)
    await user.keyboard('{Enter}')

    expect(input).not.toHaveFocus()
  })

  // B6: focus stays in the field; the combobox owner highlights the option (aria-activedescendant).
  function expectHighlighted(input: HTMLElement, name: string) {
    const option = screen.getByRole('option', { name })
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute('aria-activedescendant', option.id)
    expect(option).toHaveAttribute('aria-selected', 'true')
    expect(option).toHaveAttribute('tabindex', '-1')
  }

  async function highlightFirstOption(props: Partial<Parameters<typeof DynamicPickerInput>[0]> = {}) {
    const user = userEvent.setup()
    render(<DynamicPickerInput aria-label="Project" value="" options={['Project Alpha', 'Project Beta']} onChange={vi.fn()} {...props} />)
    const input = screen.getByRole('combobox', { name: 'Project' }) as HTMLInputElement
    await user.click(input)
    await user.keyboard('{ArrowDown}')
    const firstOption = screen.getByRole('option', { name: 'Project Alpha' })
    expectHighlighted(input, 'Project Alpha')
    expect(input).toHaveAttribute('aria-controls', screen.getByRole('listbox').id)
    return { user, input, firstOption }
  }

  it('closes the list on Escape with a row highlighted and keeps focus in the field (Z3)', async () => {
    const { user, input } = await highlightFirstOption()
    await user.keyboard('{Escape}')
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute('aria-expanded', 'false')
  })

  it('highlights the first option with ArrowDown from the input and selects it with Enter', async () => {
    const onChange = vi.fn()
    const onOptionSelect = vi.fn()
    const { user, input, firstOption } = await highlightFirstOption({ onChange, onOptionSelect })

    await user.keyboard('{Enter}')

    expect(onChange).toHaveBeenCalledWith('Project Alpha')
    expect(onOptionSelect).toHaveBeenCalledWith('Project Alpha', input)
    expect(input).not.toHaveFocus()
    expect(firstOption).not.toHaveFocus()
  })

  it('cycles the highlight with arrow keys and Home/End, with focus in the field', async () => {
    const user = userEvent.setup()
    render(
      <DynamicPickerInput
        aria-label="Project"
        value=""
        options={['Project Alpha', 'Project Beta']}
        onChange={vi.fn()}
      />,
    )

    const input = screen.getByRole('combobox', { name: 'Project' })
    await user.click(input)
    await user.keyboard('{ArrowDown}')
    expectHighlighted(input, 'Project Alpha')

    await user.keyboard('{ArrowUp}')
    expectHighlighted(input, 'Project Beta')

    await user.keyboard('{ArrowDown}')
    expectHighlighted(input, 'Project Alpha')

    await user.keyboard('{End}')
    expectHighlighted(input, 'Project Beta')

    await user.keyboard('{Home}')
    expectHighlighted(input, 'Project Alpha')
  })

  it('highlights the last option with ArrowUp from the input', async () => {
    const user = userEvent.setup()
    render(
      <DynamicPickerInput
        aria-label="Project"
        value=""
        options={['Project Alpha', 'Project Beta']}
        onChange={vi.fn()}
      />,
    )

    const input = screen.getByRole('combobox', { name: 'Project' })
    await user.click(input)
    await user.keyboard('{ArrowUp}')

    expectHighlighted(input, 'Project Beta')
  })

  it('keeps an open options menu across a transient remount with the same persist key', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const { rerender } = render(
      <DynamicPickerInput
        key="before-save"
        aria-label="Project"
        value=""
        options={['Project Alpha']}
        popupPersistKey="task:one:project"
        onChange={onChange}
      />,
    )

    await user.click(screen.getByRole('combobox', { name: 'Project' }))
    expect(screen.getByRole('option', { name: 'Project Alpha' })).toBeInTheDocument()

    rerender(
      <DynamicPickerInput
        key="after-save"
        aria-label="Project"
        value=""
        options={['Project Alpha']}
        popupPersistKey="task:one:project"
        onChange={onChange}
      />,
    )

    expect(screen.getByRole('option', { name: 'Project Alpha' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Project' })).toHaveFocus()
  })

  it('opens the shared mobile picker sheet and keeps it open when focus moves to the sheet search', async () => {
    const user = userEvent.setup()
    render(<MobileControlledPicker />)

    await user.click(screen.getByRole('combobox', { name: 'Assignees' }))

    expect(screen.getByRole('dialog', { name: 'Assignees picker' })).toBeInTheDocument()
    const sheetSearch = screen.getByRole('combobox', { name: 'Search Assignees' })
    await waitFor(() => expect(sheetSearch).toHaveFocus())
    expect(screen.getByRole('option', { name: 'Riley Example (Me)' })).toBeInTheDocument()
  })

  it('uses the live mobile sheet search value for create actions', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<MobilePickerFixture label="Project" options={[]} menuAction={{ label: 'Add project "Roadmap"', onSelect }} />)

    await user.click(screen.getByRole('combobox', { name: 'Project' }))
    const sheetSearch = await screen.findByRole('combobox', { name: 'Search Project' })
    fireEvent.change(sheetSearch, { target: { value: 'Roadmap' } })
    await user.click(screen.getByRole('option', { name: 'Add project "Roadmap"' }))

    expect(onSelect).toHaveBeenCalledWith('Roadmap', expect.any(HTMLInputElement))
  })

  it('consumes the mobile picker close tap so panel controls underneath are not activated', async () => {
    const user = userEvent.setup()
    const panelClick = vi.fn()
    render(
      <DeviceClassContext.Provider value="iphone">
        <div onClick={panelClick} onPointerDown={panelClick}>
          <button type="button">Panel button underneath</button>
          <DynamicPickerInput
            aria-label="Assignees"
            value=""
            options={['Riley Example']}
            onChange={vi.fn()}
          />
        </div>
      </DeviceClassContext.Provider>,
    )

    await user.click(screen.getByRole('combobox', { name: 'Assignees' }))
    panelClick.mockClear()
    const closeButton = await screen.findByRole('button', { name: 'Close Assignees picker' })

    fireEvent.pointerDown(closeButton)
    fireEvent.touchEnd(closeButton)
    fireEvent.click(closeButton)

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Assignees picker' })).not.toBeInTheDocument())
    expect(panelClick).not.toHaveBeenCalled()
  })

  it('closes the mobile picker when swiped down', async () => {
    const user = userEvent.setup()
    render(<MobilePickerFixture />)

    await user.click(screen.getByRole('combobox', { name: 'Assignees' }))
    const picker = await screen.findByRole('dialog', { name: 'Assignees picker' })
    const searchInput = await screen.findByRole('combobox', { name: 'Search Assignees' })
    await waitFor(() => expect(searchInput).toHaveFocus())

    swipeMobilePicker(picker, 20, 120)

    expect(searchInput).not.toHaveFocus()
    await waitFor(() => expect(picker).toHaveAttribute('data-motion-state', 'exiting'))
    expect(picker).toHaveStyle({ '--reference-picker-sheet-drag-offset': '100px' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Assignees picker' })).not.toBeInTheDocument())
  })

  it('keeps the mobile picker open when the swipe is not downward', async () => {
    const user = userEvent.setup()
    render(<MobilePickerFixture />)

    await user.click(screen.getByRole('combobox', { name: 'Assignees' }))
    const picker = await screen.findByRole('dialog', { name: 'Assignees picker' })

    swipeMobilePicker(picker, 120, 20)

    expect(screen.getByRole('dialog', { name: 'Assignees picker' })).toBeInTheDocument()
  })

  it('offers options from its own picker, never a native datalist', async () => {
    const user = userEvent.setup()
    const { container } = render(<DynamicPickerInput aria-label="Project" value="" options={['Project Alpha', 'Project Beta']} onChange={vi.fn()} />)
    const input = screen.getByRole('combobox', { name: 'Project' })
    await user.click(input)

    expect(input).not.toHaveAttribute('list')
    expect(container.ownerDocument.querySelector('datalist')).toBeNull()
    expect(screen.getByRole('option', { name: 'Project Alpha' })).toBeInTheDocument()
  })

  it('opens the desktop picker as an anchored popover portalled out of the field', async () => {
    const user = userEvent.setup()
    const { container } = render(<DynamicPickerInput aria-label="Project" value="" options={['Project Alpha']} onChange={vi.fn()} />)
    await user.click(screen.getByRole('combobox', { name: 'Project' }))

    const option = await screen.findByRole('option', { name: 'Project Alpha' })
    const popover = option.closest('[data-placement]') as HTMLElement | null
    expect(popover).not.toBeNull()
    // AnchoredPopover owns the portal and the clamped, fixed geometry.
    expect(container.contains(popover)).toBe(false)
    expect(popover?.style.position).toBe('fixed')
    expect(popover?.dataset.placement).toMatch(/^(bottom|top)/u)
  })

})
