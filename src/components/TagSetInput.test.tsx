import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TagSetInput } from './TagSetInput'

describe('TagSetInput', () => {
  it('adds a typed tag on Enter or a comma, lower case and once, and removes one with its chip', () => {
    const onChange = vi.fn()
    const view = render(<TagSetInput label="Tags" tags={['home']} onChange={onChange} />)
    const input = view.getByRole('textbox', { name: 'Add to tags' })
    fireEvent.change(input, { target: { value: '#Garden' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith(['home', 'garden'])
    fireEvent.change(input, { target: { value: 'HOME' } })
    fireEvent.keyDown(input, { key: ',' })
    expect(onChange).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Remove Tag home' }))
    expect(onChange).toHaveBeenLastCalledWith([])
  })

  it('suggests the tags in use that are not on the record yet', () => {
    const onChange = vi.fn()
    const tagSearch = (prefix: string) => [{ tag: 'garden', count: 3 }, { tag: 'gardening', count: 1 }].filter((row) => row.tag.startsWith(prefix))
    const view = render(<TagSetInput label="Tags" tags={['garden']} tagSearch={tagSearch} onChange={onChange} />)
    const input = view.getByRole('textbox', { name: 'Add to tags' })
    fireEvent.change(input, { target: { value: 'gar' } })
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['#gardening1'])
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith(['garden', 'gardening'])
  })
})
