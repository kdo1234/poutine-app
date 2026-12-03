import type { ReactElement } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ObjectFieldSchema } from '../domain/objectSchemas'
import { DeviceClassContext } from '../app/deviceClassContext'
import type { DeviceClass } from '../app/deviceClass'
import { SchemaFieldInput } from './SchemaFieldInput'

const textField: ObjectFieldSchema = {
  key: 'title',
  label: 'Title',
  type: 'string',
  ui: { control: 'text', order: 1 },
}

const dateField: ObjectFieldSchema = { ...textField, key: 'due', label: 'Due date', ui: { control: 'date', order: 1 } }

function renderField(node: ReactElement, deviceClass: DeviceClass = 'mac') {
  return render(<DeviceClassContext.Provider value={deviceClass}>{node}</DeviceClassContext.Provider>)
}

describe('SchemaFieldInput', () => {
  it('renders text fields with schema control styling and Enter-to-blur behavior', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<SchemaFieldInput field={textField} value="" icon={<span>#</span>} onChange={onChange} />)

    const input = screen.getByRole('textbox', { name: 'Title' })
    expect(input.closest('.schema-icon-control')).toBeInTheDocument()

    await user.click(input)
    await user.type(input, 'A')
    await user.keyboard('{Enter}')

    expect(onChange).toHaveBeenCalledWith('A')
    expect(input).not.toHaveFocus()
  })

  it('renders validation errors and disabled state', () => {
    render(<SchemaFieldInput field={textField} value="" icon={<span>#</span>} disabled error="Required" onChange={vi.fn()} />)

    expect(screen.getByRole('textbox', { name: 'Title' })).toBeDisabled()
    expect(screen.getByText('Required')).toHaveClass('field-error-message')
  })

  it('renders and calls a reference menu action', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(
      <SchemaFieldInput
        field={{ ...textField, key: 'project', label: 'Project', type: 'id', references: 'project', ui: { control: 'reference', order: 1 } }}
        value="Alpha"
        icon={<span>#</span>}
        referenceOptions={['Beta']}
        referenceMenuAction={{ label: 'Add project "Alpha"', onSelect }}
        onChange={vi.fn()}
      />,
    )

    const input = screen.getByRole('combobox', { name: 'Project' })
    await user.click(input)
    await user.click(screen.getByRole('option', { name: 'Add project "Alpha"' }))

    expect(onSelect).toHaveBeenCalledWith('Alpha', input)
  })

  it('renders textarea fields with dictation and expand action', async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    render(
      <SchemaFieldInput
        field={{ ...textField, ui: { control: 'textarea', order: 1 } }}
        value={['one', 'two', 'three', 'four', 'five'].join('\n')}
        icon={<span>#</span>}
        dictationButton={<button type="button">Record</button>}
        onToggleTextareaExpanded={onToggle}
        onChange={vi.fn()}
      />,
    )

    expect(screen.getByRole('button', { name: 'Record' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Expand text area' }))
    expect(onToggle).toHaveBeenCalled()
  })

  it('renders select, date, and checkbox controls', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    const onDate = vi.fn()
    const onCheckbox = vi.fn()
    render(
      <>
        <SchemaFieldInput field={{ ...textField, label: 'Status', ui: { control: 'select', order: 1 }, enumValues: ['open', 'done'] }} value="open" icon={<span>#</span>} onChange={onSelect} />
        <SchemaFieldInput field={{ ...textField, label: 'Due date', ui: { control: 'date', order: 1 } }} value="" icon={<span>#</span>} onChange={onDate} />
        <SchemaFieldInput field={{ ...textField, label: 'Urgent', ui: { control: 'checkbox', order: 1 } }} value={false} icon={<span>#</span>} onChange={onCheckbox} />
      </>,
    )

    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'done')
    await user.type(screen.getByLabelText('Due date'), '2026-05-25')
    await user.click(screen.getByRole('checkbox', { name: 'Urgent' }))

    expect(onSelect).toHaveBeenCalledWith('done')
    expect(onDate).toHaveBeenCalled()
    expect(onCheckbox).toHaveBeenCalledWith(true)
    expect(screen.getByRole('checkbox', { name: 'Urgent' }).closest('.icon-checkbox-field')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Urgent' }).closest('.schema-field')?.querySelector('.icon-checkbox-icon')).toBeInTheDocument()
  })

  it('falls back to the field label as placeholder for an unset text field (desktop and mobile)', () => {
    const nameField: ObjectFieldSchema = { ...textField, key: 'name', label: 'Name', ui: { control: 'text', order: 1 } }

    const { unmount } = renderField(<SchemaFieldInput field={nameField} value="" icon={<span>#</span>} displayLabel="Paper Name" onChange={vi.fn()} />, 'mac')
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveAttribute('placeholder', 'Name')
    unmount()

    // Text inputs render their placeholder natively on mobile too (no special date handling needed).
    renderField(<SchemaFieldInput field={nameField} value="" icon={<span>#</span>} displayLabel="Paper Name" onChange={vi.fn()} />, 'iphone')
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveAttribute('placeholder', 'Name')
  })

  it('makes object name text fields full width by default', () => {
    const nameField: ObjectFieldSchema = { ...textField, key: 'name', label: 'Name', ui: { control: 'text', order: 1 } }

    renderField(<SchemaFieldInput field={nameField} value="" icon={<span>#</span>} onChange={vi.fn()} />)

    const field = screen.getByRole('textbox', { name: 'Name' }).closest('.schema-field')
    expect(field).toHaveClass('schema-field-full')
    expect(field?.querySelector('.schema-icon-control')).toBeInTheDocument()
  })

  it('makes person first and last name text fields full width by default', () => {
    const firstNameField: ObjectFieldSchema = { ...textField, key: 'firstName', label: 'First', ui: { control: 'text', order: 1 } }
    const lastNameField: ObjectFieldSchema = { ...textField, key: 'lastName', label: 'Last', ui: { control: 'text', order: 2 } }

    renderField(
      <>
        <SchemaFieldInput field={firstNameField} value="" icon={<span>f</span>} onChange={vi.fn()} />
        <SchemaFieldInput field={lastNameField} value="" icon={<span>l</span>} onChange={vi.fn()} />
      </>,
    )

    expect(screen.getByRole('textbox', { name: 'First' }).closest('.schema-field')).toHaveClass('schema-field-full')
    expect(screen.getByRole('textbox', { name: 'Last' }).closest('.schema-field')).toHaveClass('schema-field-full')
  })

  it('renders the native date input (mm/dd/yyyy placeholder) for an unset date in mobile mode', () => {
    renderField(<SchemaFieldInput field={dateField} value="" icon={<span>#</span>} onChange={vi.fn()} />, 'iphone')

    // Native date input is always rendered so the iOS WebView shows its
    // mm/dd/yyyy placeholder; no separate "No date" / "Add date" UI.
    expect(screen.getByLabelText('Due date')).toHaveValue('')
    expect(screen.queryByText('No date')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add date' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Clear date' })).not.toBeInTheDocument()
  })

  it('lets the empty mobile date input handle direct placeholder-area taps natively', () => {
    const onChange = vi.fn()
    renderField(<SchemaFieldInput field={dateField} value="" icon={<span>#</span>} onChange={onChange} />, 'ipad')

    const input = screen.getByLabelText('Due date') as HTMLInputElement & { showPicker?: () => void }
    const showPicker = vi.fn()
    input.showPicker = showPicker

    fireEvent.pointerDown(input)
    expect(showPicker).not.toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()

    fireEvent.pointerUp(input)
    expect(showPicker).not.toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('shows the date value (no placeholder) for a set date in mobile mode', () => {
    renderField(<SchemaFieldInput field={dateField} value="2026-05-25" icon={<span>#</span>} onChange={vi.fn()} />, 'iphone')

    expect(screen.getByLabelText('Due date')).toHaveValue('2026-05-25')
    expect(screen.queryByText('No date')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Clear date' })).toBeInTheDocument()
  })

  it('renders a recurrence field with the shared picker; an unreadable string shows as Does not repeat, with the error', () => {
    const onChange = vi.fn()
    render(
      <SchemaFieldInput
        field={{ ...textField, key: 'recurrence', label: 'Recurrence', format: 'recurrence', ui: { control: 'text', order: 1, placeholder: 'daily, weekdays' } }}
        value="not-a-rule"
        icon={<span>#</span>}
        error='Recurrence is invalid: "not-a-rule"'
        onChange={onChange}
      />,
    )

    expect(screen.getByRole('combobox', { name: 'Recurrence' })).toHaveValue('none')
    expect(screen.queryByRole('textbox', { name: 'Recurrence custom' })).not.toBeInTheDocument()
    expect(screen.getByText('Recurrence is invalid: "not-a-rule"')).toHaveClass('field-error-message')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('keeps the native date input (no mobile placeholder) on desktop', () => {
    renderField(<SchemaFieldInput field={dateField} value="" icon={<span>#</span>} onChange={vi.fn()} />, 'mac')

    const input = screen.getByLabelText('Due date')
    expect(input).toHaveAttribute('type', 'date')
    expect(input).toHaveAttribute('data-empty', 'true')
    expect(screen.queryByText('No date')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add date' })).not.toBeInTheDocument()
  })
})

describe('SchemaFieldInput web addresses (TextLinkLayer)', () => {
  const nameField: ObjectFieldSchema = { key: 'name', label: 'Name', type: 'string', ui: { control: 'text', order: 1 } }
  const notesField: ObjectFieldSchema = { key: 'details', label: 'Details', type: 'string', ui: { control: 'textarea', order: 2 } }
  const taskName = 'Read https://example.com/spec (draft), then reply.'

  afterEach(() => vi.restoreAllMocks())

  it('shows an address in a task name as a link while the name is not edited; a click opens it outside the app', async () => {
    const user = userEvent.setup()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    renderField(<SchemaFieldInput field={nameField} icon={null} value={taskName} onChange={vi.fn()} />)

    const link = screen.getByRole('link', { name: 'https://example.com/spec' })
    expect(link).toHaveAttribute('href', 'https://example.com/spec')
    expect(link.closest('.text-link-layer')).not.toHaveClass('is-editing')
    await user.click(link)

    expect(open).toHaveBeenCalledWith('https://example.com/spec', '_blank', 'noopener,noreferrer')
    expect(screen.getByRole('textbox', { name: 'Name' })).not.toHaveFocus()
  })

  it('a click on the text outside the link starts editing, and the field shows its own text', async () => {
    const user = userEvent.setup()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const onChange = vi.fn()
    renderField(<SchemaFieldInput field={nameField} icon={null} value={taskName} onChange={onChange} />)

    const input = screen.getByRole('textbox', { name: 'Name' })
    await user.click(input)
    await user.type(input, '!')

    expect(input).toHaveFocus()
    expect(screen.getByRole('link', { name: 'https://example.com/spec' }).closest('.text-link-layer')).toHaveClass('is-editing')
    expect(onChange).toHaveBeenLastCalledWith(`${taskName}!`)
    expect(open).not.toHaveBeenCalled()
  })

  it('Tab reaches the link after the field and Enter opens it', async () => {
    const user = userEvent.setup()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    renderField(<SchemaFieldInput field={nameField} icon={null} value={taskName} onChange={vi.fn()} />)

    await user.click(screen.getByRole('textbox', { name: 'Name' }))
    await user.tab()
    const link = screen.getByRole('link', { name: 'https://example.com/spec' })
    expect(link).toHaveFocus()
    expect(link.closest('.text-link-layer')).not.toHaveClass('is-editing')
    await user.keyboard('{Enter}')

    expect(open).toHaveBeenCalledWith('https://example.com/spec', '_blank', 'noopener,noreferrer')
  })

  it('links a multi-line text field and leaves text with no address, or with an unsafe one, plain', () => {
    renderField(<>
      <SchemaFieldInput field={notesField} icon={null} value={'Notes\nsee www.example.org/a.'} onChange={vi.fn()} />
      <SchemaFieldInput field={textField} icon={null} value="Call Anna javascript:alert(1) file:///etc/passwd" onChange={vi.fn()} />
    </>)

    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['https://www.example.org/a'])
    expect(screen.getByRole('link').closest('.text-link-layer')).toHaveClass('is-multiline')
  })
})
