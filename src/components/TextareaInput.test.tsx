import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { TextareaInput } from './TextareaInput'
import { textareaRows } from './textareaInputModel'

describe('TextareaInput', () => {
  it('lets user text choose its own direction (BL9, L10N-14)', () => {
    render(<TextareaInput label="Body" value="مرحبا" onChange={vi.fn()} />)
    expect(screen.getByLabelText('Body')).toHaveAttribute('dir', 'auto')
  })

  it('calculates collapsed and expanded rows like schema textareas', () => {
    const value = ['one', 'two', 'three', 'four', 'five'].join('\n')

    expect(textareaRows(value, false)).toBe(4)
    expect(textareaRows(value, true)).toBe(5)
  })

  it('renders chevron expand and collapse buttons only when content is collapsible', async () => {
    const user = userEvent.setup()
    const onToggleExpanded = vi.fn()
    const { rerender } = render(
      <TextareaInput
        label="Body"
        value={['one', 'two', 'three', 'four', 'five'].join('\n')}
        expandable
        onChange={vi.fn()}
        onToggleExpanded={onToggleExpanded}
      />,
    )

    const expandButton = screen.getByRole('button', { name: 'Expand text area' })
    expect(expandButton.querySelector('.lucide-chevron-down')).toBeInTheDocument()
    await user.click(expandButton)

    const textarea = screen.getByRole('textbox', { name: 'Body' })
    expect(textarea).toHaveClass('textarea-control-input')
    expect(textarea).toHaveClass('multiline-textarea')
    expect(textarea.closest('.textarea-control')).toHaveClass('field-control')
    expect(onToggleExpanded).toHaveBeenCalled()

    rerender(
      <TextareaInput
        label="Body"
        value={['one', 'two', 'three', 'four', 'five'].join('\n')}
        expandable
        expanded
        onChange={vi.fn()}
        onToggleExpanded={onToggleExpanded}
      />,
    )

    expect(screen.getByRole('button', { name: 'Collapse text area' }).querySelector('.lucide-chevron-up')).toBeInTheDocument()
  })
})
