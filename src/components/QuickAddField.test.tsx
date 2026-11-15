import { act, fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { describe, expect, it } from 'vitest'
import { quickAddLinkQueryAt } from '../domain/quickAddChips'
import { QuickAddFieldTail, useQuickAddField } from './QuickAddField'

const objects = [{ kind: 'project' as const, id: 'project_garden', title: 'Garden', exists: true }]
const linkSearch = (query: string) => objects.filter((row) => row.title.toLowerCase().includes(query.trim().toLowerCase()))

function Harness() {
  const [value, setValue] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  const field = useQuickAddField({ text: value, onTextChange: setValue, inputRef: ref, searches: {}, linkSearch })
  return (
    <>
      <textarea aria-label="Body" ref={ref} value={value} {...field.fieldProps} onChange={(event) => setValue(event.target.value)} onKeyDown={(event) => { field.onKeyDown(event) }} />
      {field.popup}
    </>
  )
}

describe('quick-add [[ links', () => {
  it('finds the [[ query the caret ends', () => {
    expect(quickAddLinkQueryAt('See [[gar', 9)).toEqual({ start: 4, end: 9, query: 'gar' })
    expect(quickAddLinkQueryAt('See [[Garden]] done', 19)).toBeNull()
  })

  it('replaces [[query with the picked object link', async () => {
    render(<Harness />)
    const body = screen.getByRole('textbox', { name: 'Body' }) as HTMLTextAreaElement
    body.focus()
    fireEvent.change(body, { target: { value: 'See [[gar' } })
    body.setSelectionRange(9, 9)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)) })
    fireEvent.keyDown(body, { key: 'Enter' })
    expect(body.value).toBe('See [Garden](poutine://object/project_garden) ')
  })
})

describe('quick-add field Esc', () => {
  function EscHarness() {
    const [value, setValue] = useState('Seed #garden')
    const ref = useRef<HTMLTextAreaElement>(null)
    const field = useQuickAddField({ text: value, onTextChange: setValue, inputRef: ref, searches: {}, linkSearch })
    return (
      <>
        <textarea aria-label="Body" ref={ref} value={value} {...field.fieldProps} onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => { if (field.clearOnEscape(event, () => setValue(''))) return }} />
        <QuickAddFieldTail field={field} />
      </>
    )
  }

  it('clearOnEscape empties the text and the chips on Esc and leaves other keys alone', () => {
    render(<EscHarness />)
    const body = screen.getByRole('textbox', { name: 'Body' }) as HTMLTextAreaElement
    expect(screen.getAllByRole('listitem', { name: 'Tag garden' }).length).toBe(1)
    fireEvent.keyDown(body, { key: 'a' })
    expect(body.value).toBe('Seed #garden')
    fireEvent.keyDown(body, { key: 'Escape' })
    expect(body.value).toBe('')
    expect(screen.queryAllByRole('listitem', { name: 'Tag garden' }).length).toBe(0)
  })
})
