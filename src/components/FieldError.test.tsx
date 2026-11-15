import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SelectInput } from './FormAtoms'
import { TextInput } from './TextInput'
import { TextareaInput } from './TextareaInput'

const noop = () => undefined

describe('field primitives\' error prop (A11-14)', () => {
  it.each([
    ['TextInput', () => <TextInput label="Name" value="" aria-describedby="hint" error="Enter a name." onChange={noop} />, 'textbox'],
    ['TextareaInput', () => <TextareaInput label="Name" value="" aria-describedby="hint" error="Enter a name." onChange={noop} />, 'textbox'],
    ['SelectInput', () => <SelectInput label="Name" value="" aria-describedby="hint" error="Enter a name." onChange={noop}><option value="">-</option></SelectInput>, 'combobox'],
  ] as const)('%s renders the message with an id, marks the control invalid and names the message after its description', (_name, field, role) => {
    render(<><span id="hint">Hint</span>{field()}</>)
    const control = screen.getByRole(role, { name: 'Name' })
    expect(control).toHaveAttribute('aria-invalid', 'true')
    const [hint, errorId] = (control.getAttribute('aria-describedby') ?? '').split(' ')
    expect(hint).toBe('hint')
    expect(document.getElementById(errorId ?? '')).toHaveTextContent('Enter a name.')
  })

  it('without an error the control keeps only its own description and is not invalid', () => {
    render(<TextInput label="Name" value="" aria-describedby="hint" onChange={noop} />)
    const control = screen.getByRole('textbox', { name: 'Name' })
    expect(control).not.toHaveAttribute('aria-invalid')
    expect(control).toHaveAttribute('aria-describedby', 'hint')
  })
})
