import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { TextInput } from './TextInput'

describe('TextInput', () => {
  it('lets user text choose its own direction (BL9, L10N-14)', () => {
    render(<TextInput label="Titel" value="مرحبا" onChange={vi.fn()} />)
    expect(screen.getByLabelText('Titel')).toHaveAttribute('dir', 'auto')
  })

  it('uses the shared schema control class and emits string changes', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<TextInput label="Task title" value="" placeholder="Task title" onChange={onChange} />)

    await user.type(screen.getByRole('textbox', { name: 'Task title' }), 'Ship')

    const control = screen.getByRole('textbox', { name: 'Task title' }).closest('.text-input-control')
    expect(control).toBeInTheDocument()
    expect(control).toHaveClass('field-control')
    expect(control).toHaveClass('schema-icon-control')
    expect(onChange).toHaveBeenLastCalledWith('p')
  })

  it('blurs on Enter by default', async () => {
    const user = userEvent.setup()
    render(<TextInput label="Task title" value="Ship" onChange={vi.fn()} />)

    const input = screen.getByRole('textbox', { name: 'Task title' })
    await user.click(input)
    await user.keyboard('{Enter}')

    expect(input).not.toHaveFocus()
  })

  it('renders the icon before the input, which the icon reserve in CSS keys on', () => {
    const { rerender } = render(<TextInput label="Name" value="" onChange={vi.fn()} />)
    expect(screen.getByRole('textbox', { name: 'Name' }).previousElementSibling).toBeNull()
    rerender(<TextInput label="Name" value="" icon={<span className="schema-control-icon">#</span>} onChange={vi.fn()} />)
    expect(screen.getByRole('textbox', { name: 'Name' }).previousElementSibling).toHaveClass('schema-control-icon')
  })
})
