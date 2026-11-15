import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { CheckboxInput, DateInput, EmptyState, FileInput, MenuItem, NumberInput, Pill, ProgressIndicator, RadioGroup, RangeInput, SelectInput, SettingsToggleRow, ToggleInput } from './FormAtoms'

describe('form atoms', () => {
  it('renders select input with shared control classes', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <SelectInput label="Status" value="open" onChange={onChange}>
        <option value="open">Open</option>
        <option value="done">Done</option>
      </SelectInput>,
    )

    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'done')

    expect(screen.getByRole('combobox', { name: 'Status' }).closest('.schema-select-control')).toBeInTheDocument()
    expect(onChange).toHaveBeenCalledWith('done')
  })

  it('renders date and number inputs with accessible labels', async () => {
    const user = userEvent.setup()
    const onDateChange = vi.fn()
    const onNumberChange = vi.fn()
    render(
      <>
        <DateInput label="Due date" value="" onChange={onDateChange} />
        <NumberInput label="Retry count" value="" onChange={onNumberChange} />
      </>,
    )

    await user.type(screen.getByLabelText('Due date'), '2026-05-25')
    await user.type(screen.getByRole('spinbutton', { name: 'Retry count' }), '3')

    expect(onDateChange).toHaveBeenCalled()
    expect(onNumberChange).toHaveBeenLastCalledWith('3')
  })

  it('renders checkbox and toggle controls with native semantics', async () => {
    const user = userEvent.setup()
    const onCheckboxChange = vi.fn()
    const onToggleChange = vi.fn()
    render(
      <>
        <CheckboxInput label="Urgent" checked={false} onChange={onCheckboxChange} />
        <ToggleInput label="Advanced mode" checked={false} onChange={onToggleChange} />
      </>,
    )

    await user.click(screen.getByRole('checkbox', { name: 'Urgent' }))
    await user.click(screen.getByRole('switch', { name: 'Advanced mode' }))

    expect(onCheckboxChange).toHaveBeenCalledWith(true)
    expect(onToggleChange).toHaveBeenCalledWith(true)
  })

  it('CheckboxInput sets data-checked immediately on click without waiting for parent re-render', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    // Render with checked=false; the parent does NOT re-render after the click.
    render(<CheckboxInput label="Urgent" checked={false} onChange={onChange} />)

    const control = screen.getByRole('checkbox', { name: 'Urgent' }).closest('[class*="icon-checkbox-control"]') as HTMLElement
    expect(control).not.toHaveAttribute('data-checked')

    await user.click(screen.getByRole('checkbox', { name: 'Urgent' }))

    // data-checked must be set by local state before any parent prop update arrives.
    expect(control).toHaveAttribute('data-checked')
    expect(onChange).toHaveBeenCalledWith(true)
  })

  it('CheckboxInput toggles when tapping the rounded control surface', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<CheckboxInput label="Urgent" checked={false} icon={<span aria-hidden="true">!</span>} onChange={onChange} />)

    const control = screen.getByRole('checkbox', { name: 'Urgent' }).closest('[class*="icon-checkbox-control"]') as HTMLElement
    await user.click(control)

    expect(onChange).toHaveBeenCalledWith(true)
    expect(control).toHaveAttribute('data-checked')
  })

  it('CheckboxInput updates data-checked via DOM ref synchronously in onChange (no React re-render needed)', () => {
    const onChange = vi.fn()
    render(<CheckboxInput label="Urgent" checked={false} onChange={onChange} />)

    const input = screen.getByRole('checkbox', { name: 'Urgent' })
    const control = input.closest('[class*="icon-checkbox-control"]') as HTMLElement
    expect(control).not.toHaveAttribute('data-checked')

    // Simulate the change event synchronously — no act() wrapping to defer React flush.
    fireEvent.click(input)

    // The DOM ref mutation must have applied data-checked synchronously.
    expect(control).toHaveAttribute('data-checked')
  })

  it('DateInput does not fire onChange for spurious empty events when value is non-empty', () => {
    const onChange = vi.fn()
    const { rerender } = render(<DateInput label="Due date" value="" onChange={onChange} />)

    const input = screen.getByLabelText('Due date')

    // User picks a date — real change event.
    act(() => { fireEvent.change(input, { target: { value: '2026-06-15' } }) })
    expect(onChange).toHaveBeenCalledWith('2026-06-15')
    onChange.mockClear()

    // Parent re-renders with the new value.
    rerender(<DateInput label="Due date" value="2026-06-15" onChange={onChange} />)

    // iOS fires a spurious empty-string change event; it must be discarded.
    act(() => {
      Object.defineProperty(document, 'activeElement', { value: document.body, configurable: true })
      fireEvent.change(input, { target: { value: '' } })
    })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('DateInput suppresses spurious empty events even before parent re-renders (lastSentRef fix)', () => {
    const onChange = vi.fn()
    render(<DateInput label="Due date" value="" onChange={onChange} />)

    const input = screen.getByLabelText('Due date')

    // User picks a date (value was '' at the last render).
    act(() => { fireEvent.change(input, { target: { value: '2026-06-15' } }) })
    expect(onChange).toHaveBeenCalledWith('2026-06-15')
    onChange.mockClear()

    // iOS fires a spurious empty event in the SAME JS task — parent has NOT re-rendered yet.
    // The stale-closure value prop is still '', but lastSentRef was updated to '2026-06-15'
    // immediately when onChange was called, so the spurious event must be suppressed.
    act(() => {
      Object.defineProperty(document, 'activeElement', { value: document.body, configurable: true })
      fireEvent.change(input, { target: { value: '' } })
    })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('renders shared display atoms', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(
      <>
        <Pill>Urgent</Pill>
        <EmptyState>No matches</EmptyState>
        <ProgressIndicator label="Loading panel…" />
        <MenuItem onClick={onClick}>Open</MenuItem>
      </>,
    )

    expect(screen.getByText('Urgent')).toHaveClass('pill')
    expect(screen.getByText('No matches')).toHaveClass('dock-empty')
    expect(screen.getByRole('status', { name: 'Loading panel…' })).toHaveClass('progress-indicator')
    expect(screen.getByRole('status', { name: 'Loading panel…' })).toHaveAttribute('aria-busy', 'true')
    await user.click(screen.getByRole('menuitem', { name: 'Open' }))
    expect(onClick).toHaveBeenCalled()
  })

  it('MenuItem says why a disabled item is disabled (FR35)', () => {
    render(<MenuItem disabled tooltip="This task has 1 subtask.">Delete</MenuItem>)
    const item = screen.getByRole('menuitem', { name: 'Delete' })
    expect(item).toBeDisabled()
    expect(item).toHaveAttribute('title', 'This task has 1 subtask.')
    expect(item).toHaveAccessibleDescription('This task has 1 subtask.')
  })

  it('SelectInput puts inputClassName on the select and className on its wrapper', () => {
    render(
      <SelectInput label="Model" value="a" controlClassName="field-bare" className="chooser" inputClassName="settings-select" onChange={() => {}}>
        <option value="a">A</option>
      </SelectInput>,
    )

    const select = screen.getByRole('combobox', { name: 'Model' })
    expect(select).toHaveClass('settings-select')
    expect(select.parentElement).toHaveClass('field-bare', 'chooser')
  })

  it('CheckboxInput draws visible label text inside its label', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<CheckboxInput controlClassName="calendar-kind-filter" label="Tasks" checked={false} onChange={onChange}>Tasks</CheckboxInput>)

    await user.click(screen.getByText('Tasks'))

    expect(onChange).toHaveBeenCalledWith(true)
    expect(screen.getByText('Tasks').closest('label')).toHaveClass('calendar-kind-filter')
  })

  it('RangeInput reports numbers and is named by its label', () => {
    const onChange = vi.fn()
    render(<RangeInput label="Volume" min={0} max={100} step={5} value={50} onChange={onChange} />)

    fireEvent.change(screen.getByRole('slider', { name: 'Volume' }), { target: { value: '80' } })

    expect(onChange).toHaveBeenCalledWith(80)
    expect(screen.getByRole('slider', { name: 'Volume' })).toHaveClass('range-input')
  })

  it('SettingsToggleRow names the box by its title, describes it, and snaps back when the host refuses', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<SettingsToggleRow title="Open at login" description="Starts the app when you log in." checked={false} onChange={onChange} />)

    const box = screen.getByRole('checkbox', { name: 'Open at login' })
    expect(box).toHaveAccessibleDescription('Starts the app when you log in.')
    await user.click(box)

    expect(onChange).toHaveBeenCalledWith(true)
    expect(box).not.toBeChecked()
  })

  it('RadioGroup checks the current option and reports the chosen one', async () => {
    const user = userEvent.setup()
    function Harness() {
      const [value, setValue] = useState<'dense' | 'comfy'>('dense')
      return (
        <RadioGroup
          label="Layout density"
          name="density"
          optionClassName="backend-option"
          value={value}
          options={[{ value: 'dense', label: 'Dense' }, { value: 'comfy', label: 'Comfy' }]}
          onChange={setValue}
        />
      )
    }
    render(<Harness />)

    expect(screen.getByRole('radiogroup', { name: 'Layout density' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Dense' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: 'Comfy' }))

    expect(screen.getByRole('radio', { name: 'Comfy' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Comfy' }).closest('label')).toHaveClass('button-option', 'backend-option', 'button-selected')
  })

  it('CheckboxInput, SettingsToggleRow and RadioGroup inputs are the shared box-input that iPhone and iPad draw as a 44 pt accessibility element (A11-15)', () => {
    render(
      <>
        <CheckboxInput label="Tasks" checked onChange={() => {}}>Tasks</CheckboxInput>
        <SettingsToggleRow title="Sync when I get home" checked={false} onChange={() => {}} />
        <RadioGroup label="Mode" name="mode" value="a" options={[{ value: 'a', label: 'A' }]} onChange={() => {}} />
      </>,
    )
    expect(screen.getByRole('checkbox', { name: 'Tasks' })).toHaveClass('box-input')
    expect(screen.getByRole('checkbox', { name: 'Sync when I get home' })).toHaveClass('box-input')
    expect(screen.getByRole('radio', { name: 'A' })).toHaveClass('box-input')
  })

  it('FileInput stays out of the tab order, reports chosen files and clears itself', () => {
    const onFiles = vi.fn()
    const { container } = render(<FileInput accept="image/*" multiple onFiles={onFiles} />)
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    const photo = new File(['x'], 'photo.png', { type: 'image/png' })

    fireEvent.change(input, { target: { files: [photo] } })

    expect(onFiles).toHaveBeenCalledWith([photo])
    expect(input).toHaveAttribute('tabindex', '-1')
    expect(input).toHaveAttribute('aria-hidden', 'true')
    expect(input).toHaveClass('sr-only')
  })
})
