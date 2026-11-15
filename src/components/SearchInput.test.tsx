import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { SearchInput } from './SearchInput'

describe('SearchInput', () => {
  it('lets user text choose its own direction (BL9, L10N-14)', () => {
    render(<SearchInput label="Suche" value="שלום" onChange={vi.fn()} />)
    expect(screen.getByLabelText('Suche')).toHaveAttribute('dir', 'auto')
  })

  it('blurs when Enter is pressed', async () => {
    const user = userEvent.setup()
    render(<SearchInput label="Search tasks" value="launch" onChange={vi.fn()} />)

    const input = screen.getByRole('searchbox', { name: 'Search tasks' })
    await user.click(input)
    await user.keyboard('{Enter}')

    expect(input).not.toHaveFocus()
  })

  it('keeps the dictation button inside the search field, after the input', () => {
    render(
      <SearchInput
        label="Search tasks"
        value=""
        onChange={vi.fn()}
        dictationButton={<span className="field-dictation-anchor"><button type="button">Record</button></span>}
      />,
    )

    const root = screen.getByRole('searchbox', { name: 'Search tasks' }).closest('.search-input') as HTMLElement
    expect(root).toHaveClass('field-control')
    const control = root.querySelector('.search-input-control') as HTMLElement
    expect(control).not.toHaveClass('dictatable-control')
    expect(control.lastElementChild).toHaveClass('field-dictation-anchor')
    expect(root.getAttribute('style')).toBeNull()
  })

  it('shows a clear button when search text is present', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<SearchInput label="Search tasks" value="launch" onChange={onChange} />)

    await user.click(screen.getByRole('button', { name: 'Clear Search tasks' }))

    expect(onChange).toHaveBeenCalledWith('')
  })

  it('uses shared clear chrome instead of native browser search chrome', () => {
    render(<SearchInput label="Search tasks" value="launch" onChange={vi.fn()} />)

    const input = screen.getByRole('searchbox', { name: 'Search tasks' })

    expect(input).toHaveAttribute('type', 'text')
    expect(input).toHaveAttribute('enterkeyhint', 'search')
  })
})
