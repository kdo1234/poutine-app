import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { AddNoteRow } from './AddNoteRow'

const projects = [{ kind: 'project' as const, id: 'project_garden', title: 'Garden', exists: true }]
const searches = { '^': (query: string) => projects.filter((row) => row.title.toLowerCase().includes(query.trim().toLowerCase())) }

async function type(input: HTMLElement, value: string) {
  input.focus()
  fireEvent.change(input, { target: { value } })
  ;(input as HTMLTextAreaElement).setSelectionRange(value.length, value.length)
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)) })
}

describe('AddNoteRow', () => {
  it('saves the first line as the title with its tags cut, and keeps date words as words', async () => {
    const onCreate = vi.fn()
    const view = render(<AddNoteRow scope={{ people: ['person_me'] }} searches={searches} onCreate={onCreate} />)
    const input = view.getByRole('textbox', { name: 'Add note' })
    await type(input, 'Seed order for tomorrow #garden')
    expect(screen.getByRole('listitem', { name: 'Tag garden' })).toBeInTheDocument()
    expect(screen.queryByRole('listitem', { name: /^Due / })).not.toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCreate).toHaveBeenCalledWith('Seed order for tomorrow', { people: ['person_me'], tags: ['garden'] }, { ignoredTokens: [], open: false, created: [] })
  })

  it('clears the text and the chips on Esc, as the task row does', async () => {
    const view = render(<AddNoteRow scope={{}} searches={searches} onCreate={vi.fn()} />)
    const input = view.getByRole('textbox', { name: 'Add note' })
    await type(input, 'Seed order #garden')
    expect(screen.getAllByRole('listitem', { name: 'Tag garden' }).length).toBe(1)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveValue('')
    expect(screen.queryAllByRole('listitem', { name: 'Tag garden' }).length).toBe(0)
  })

  it('files the note in a picked project, keeps a Shift-Enter body, and opens it on ⌘↩', async () => {
    const onCreate = vi.fn()
    const view = render(<AddNoteRow scope={{}} searches={searches} onCreate={onCreate} />)
    const input = view.getByRole('textbox', { name: 'Add note' })
    await type(input, 'Bed plan ^gar')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input).toHaveValue('Bed plan')
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(onCreate).not.toHaveBeenCalled()
    await type(input, 'Bed plan\nRows of three')
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true })
    expect(onCreate).toHaveBeenCalledWith('Bed plan\nRows of three', { projectId: 'project_garden' }, { ignoredTokens: [], open: true, created: [] })
  })

  it('links an object typed after [[ with its markdown link', async () => {
    const onCreate = vi.fn()
    const view = render(<AddNoteRow scope={{}} searches={searches} onCreate={onCreate} />)
    const input = view.getByRole('textbox', { name: 'Add note' })
    await type(input, 'Plan\nSee [[gar')
    expect(screen.getByRole('dialog', { name: 'Link an object' })).toBeInTheDocument()
  })

  it('draws the field frame with the add-note-row class that lets its textarea fill and grow', () => {
    const view = render(<AddNoteRow scope={{}} onCreate={vi.fn()} />)
    const input = view.getByRole('textbox', { name: 'Add note' })
    expect(input.parentElement).toHaveClass('textarea-control', 'add-note-row')
    expect(input).toHaveAttribute('rows', '1')
  })
})
