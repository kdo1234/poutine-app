import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DeviceClassContext } from '../app/deviceClassContext'
import { AddTaskRow } from './AddTaskRow'
import { at } from '../test/at';

describe('AddTaskRow', () => {
  it('saves on Enter, keeps the row, and clears on Esc', () => {
    const onCreate = vi.fn()
    const view = render(<AddTaskRow scope={{ projectId: 'project_house' }} onCreate={onCreate} />)
    const input = view.getByRole('textbox', { name: 'Add task' })
    fireEvent.change(input, { target: { value: '  Buy milk  ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCreate).toHaveBeenCalledWith('Buy milk', { projectId: 'project_house' }, { ignoredTokens: [], notShownHere: false })
    expect(input).toHaveValue('')
    expect(input).toHaveFocus()

    fireEvent.change(input, { target: { value: 'Later' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveValue('')
    expect(onCreate).toHaveBeenCalledTimes(1)
  })

  it('does not save a blank title or while disabled', () => {
    const onCreate = vi.fn()
    const view = render(<AddTaskRow scope={{}} disabled onCreate={onCreate} />)
    const input = view.getByRole('textbox', { name: 'Add task' })
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.change(input, { target: { value: 'Buy milk' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCreate).not.toHaveBeenCalled()
  })

  const people = [
    { kind: 'person' as const, id: 'person_maya', title: 'Maya Lopez', exists: true },
    { kind: 'person' as const, id: 'person_mark', title: 'Mark Ode', exists: true },
  ]
  const projects = [
    { kind: 'project' as const, id: 'project_garden', title: 'Garden', exists: true },
  ]
  const searches = {
    '@': (query: string) => people.filter((row) => row.title.toLowerCase().includes(query.trim().toLowerCase())),
    '^': (query: string) => projects.filter((row) => row.title.toLowerCase().includes(query.trim().toLowerCase())),
  }

  async function type(input: HTMLElement, value: string) {
    input.focus()
    fireEvent.change(input, { target: { value } })
    ;(input as HTMLInputElement).setSelectionRange(value.length, value.length)
    // The picker's first query runs at once; its answer settles on the next tick.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)) })
  }

  it('picks a person with @ and a project with ^, keeps their ids and cuts the typed names', async () => {
    const onCreate = vi.fn()
    const view = render(<AddTaskRow scope={{ projectId: 'project_house' }} searches={searches} onCreate={onCreate} />)
    const input = view.getByRole('textbox', { name: 'Add task' })
    await type(input, 'Call @ma')
    expect(screen.getByRole('option', { name: /Maya Lopez/ })).toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input).toHaveValue('Call')
    expect(screen.getByRole('listitem', { name: 'Assignee Maya Lopez' })).toBeInTheDocument()
    expect(onCreate).not.toHaveBeenCalled()

    await type(input, 'Call about the ^gar')
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(input).toHaveValue('Call about the')
    expect(screen.getByRole('listitem', { name: 'Project Garden' })).toBeInTheDocument()

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCreate).toHaveBeenCalledWith('Call about the', { projectId: 'project_garden', assignees: ['person_maya'] }, { ignoredTokens: [], notShownHere: true })
    expect(screen.queryByRole('list', { name: 'Read from the title' })).not.toBeInTheDocument()
  })

  it('reads a date and urgency, and a removed chip keeps its words', async () => {
    const onCreate = vi.fn()
    const view = render(<AddTaskRow scope={{}} searches={searches} onCreate={onCreate} />)
    const input = view.getByRole('textbox', { name: 'Add task' })
    await type(input, 'Buy milk 2026-11-03 !')
    expect(screen.getByRole('listitem', { name: 'Due 2026-11-03' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Urgent' }))
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCreate).toHaveBeenCalledWith('Buy milk !', { dueDate: '2026-11-03' }, { ignoredTokens: ['urgency:!'], notShownHere: false })
  })

  it('says when a typed date moves the task out of a dated list', async () => {
    const onCreate = vi.fn()
    const view = render(<AddTaskRow scope={{ dueDate: '2026-10-31' }} searches={searches} onCreate={onCreate} />)
    const input = view.getByRole('textbox', { name: 'Add task' })
    await type(input, 'Buy milk 2026-11-03')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCreate).toHaveBeenCalledWith('Buy milk', { dueDate: '2026-11-03' }, { ignoredTokens: [], notShownHere: true })
  })

  it('closes the popup on the first Esc and clears on the second', async () => {
    const onCreate = vi.fn()
    const view = render(<AddTaskRow scope={{}} searches={searches} onCreate={onCreate} />)
    const input = view.getByRole('textbox', { name: 'Add task' })
    await type(input, 'Call @ma')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('option', { name: /Maya Lopez/ })).not.toBeInTheDocument()
    expect(input).toHaveValue('Call @ma')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveValue('')
  })

  it('turns the last picked chip back into text on Backspace at the start', async () => {
    const view = render(<AddTaskRow scope={{}} searches={searches} onCreate={vi.fn()} />)
    const input = view.getByRole('textbox', { name: 'Add task' }) as HTMLInputElement
    await type(input, '@mar')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByRole('listitem', { name: 'Assignee Mark Ode' })).toBeInTheDocument()
    input.setSelectionRange(0, 0)
    fireEvent.keyDown(input, { key: 'Backspace' })
    expect(input).toHaveValue('@Mark Ode')
    expect(screen.queryByRole('listitem', { name: 'Assignee Mark Ode' })).not.toBeInTheDocument()
  })

  it('does not open a popup while an IME is composing', async () => {
    const view = render(<AddTaskRow scope={{}} searches={searches} onCreate={vi.fn()} />)
    const input = view.getByRole('textbox', { name: 'Add task' })
    fireEvent.compositionStart(input)
    await type(input, 'Call @ma')
    expect(screen.queryByRole('option', { name: /Maya Lopez/ })).not.toBeInTheDocument()
    fireEvent.compositionEnd(input)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)) })
    expect(screen.getByRole('option', { name: /Maya Lopez/ })).toBeInTheDocument()
  })

  it('offers "Create person" for a typed name nobody has, and sends the new person with the task', async () => {
    const onCreate = vi.fn()
    const view = render(<AddTaskRow scope={{}} searches={searches} onCreate={onCreate} />)
    const input = view.getByRole('textbox', { name: 'Add task' })
    await type(input, 'Call @Zed')
    // No match, so the create row is the only row and Enter chooses it.
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByRole('listitem', { name: 'Assignee Zed' })).toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Enter' })
    const [, scopeArg, options] = onCreate.mock.calls[0] as [string, { assignees: string[] }, { created: Array<{ kind: string; id: string; name: string }> }]
    expect(options.created).toEqual([{ kind: 'person', id: expect.stringMatching(/^person_/u), name: 'Zed' }])
    expect(scopeArg.assignees).toEqual([at(options.created, 0).id])
  })

  it('offers no create row when a result already has the typed name', async () => {
    const view = render(<AddTaskRow scope={{}} searches={searches} onCreate={vi.fn()} />)
    await type(view.getByRole('textbox', { name: 'Add task' }), 'Call @Maya Lopez')
    expect(screen.getByRole('option', { name: /Maya Lopez/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Create person/ })).not.toBeInTheDocument()
  })

  it('opens the date picker after a typed * and writes the picked day in its place', async () => {
    const view = render(<AddTaskRow scope={{}} searches={searches} onCreate={vi.fn()} />)
    const input = view.getByRole('textbox', { name: 'Add task' })
    await type(input, 'Buy milk *')
    const day = screen.getByLabelText('Due date', { selector: 'input' })
    fireEvent.change(day, { target: { value: '2026-11-03' } })
    expect(input).toHaveValue('Buy milk 2026-11-03 ')
    expect(screen.getByRole('listitem', { name: 'Due 2026-11-03' })).toBeInTheDocument()
  })

  it('closes the date picker on Escape from the picker and keeps the typed words (the modal owner takes it)', async () => {
    const view = render(<AddTaskRow scope={{}} searches={searches} onCreate={vi.fn()} />)
    const input = view.getByRole('textbox', { name: 'Add task' })
    await type(input, 'Buy milk *')
    const fromPicker = screen.getByLabelText('Due date', { selector: 'input' })
    const pickerEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    act(() => { fromPicker.dispatchEvent(pickerEvent) })
    expect(pickerEvent.defaultPrevented).toBe(true)
    expect(screen.queryByLabelText('Due date', { selector: 'input' })).not.toBeInTheDocument()
    expect(input).toHaveValue('Buy milk *')
  })

  it('closes the date picker on Escape from the field without clearing the row', async () => {
    const view = render(<AddTaskRow scope={{}} searches={searches} onCreate={vi.fn()} />)
    const input = view.getByRole('textbox', { name: 'Add task' })
    await type(input, 'Buy milk *')
    expect(screen.getByLabelText('Due date', { selector: 'input' })).toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByLabelText('Due date', { selector: 'input' })).not.toBeInTheDocument()
    expect(input).toHaveValue('Buy milk *')
  })

  it('on iPhone the popup tray is a layer: Escape from outside the field closes it and is stopped', async () => {
    const view = render(<DeviceClassContext.Provider value="iphone"><AddTaskRow scope={{}} searches={searches} onCreate={vi.fn()} /></DeviceClassContext.Provider>)
    const input = view.getByRole('textbox', { name: 'Add task' })
    await type(input, 'Call @mor')
    expect(document.querySelector('.quick-add-tray')).not.toBeNull()
    const leaked = vi.fn()
    window.addEventListener('keydown', leaked)
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    act(() => { document.body.dispatchEvent(event) })
    window.removeEventListener('keydown', leaked)
    expect(event.defaultPrevented).toBe(true)
    expect(leaked).not.toHaveBeenCalled()
    expect(document.querySelector('.quick-add-tray')).toBeNull()
  })

  it('puts the caret where the picked name was at once, before the next key can land', async () => {
    const view = render(<AddTaskRow scope={{}} searches={searches} onCreate={vi.fn()} />)
    const input = view.getByRole('textbox', { name: 'Add task' }) as HTMLInputElement
    input.focus()
    fireEvent.change(input, { target: { value: 'Call @mor about it' } })
    input.setSelectionRange(9, 9)
    fireEvent.select(input)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)) })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input).toHaveValue('Call about it')
    // No frame has passed: a key typed now goes after "Call ", not at the end.
    expect(input.selectionStart).toBe(5)
  })

  it('completes a #tag from the tags in use and saves the tags, cut from the title', async () => {
    const onCreate = vi.fn()
    const tagSearch = (prefix: string) => [{ tag: 'garden', count: 3 }, { tag: 'gardening', count: 1 }].filter((row) => row.tag.startsWith(prefix))
    const view = render(<AddTaskRow scope={{ tags: ['home'] }} searches={searches} tagSearch={tagSearch} onCreate={onCreate} />)
    const input = view.getByRole('textbox', { name: 'Add task' })
    await type(input, 'Weed the beds #gar')
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['#garden3', '#gardening1'])
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input).toHaveValue('Weed the beds #garden ')
    expect(screen.getByRole('listitem', { name: 'Tag garden' })).toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCreate).toHaveBeenCalledWith('Weed the beds', { tags: ['home', 'garden'] }, { ignoredTokens: [], notShownHere: false })
  })

  it('shows the trigger key row on iPhone while the field has focus, and a key types at the caret', () => {
    const view = render(<DeviceClassContext.Provider value="iphone"><AddTaskRow scope={{}} onCreate={vi.fn()} /></DeviceClassContext.Provider>)
    const input = view.getByRole('textbox', { name: 'Add task' }) as HTMLInputElement
    expect(screen.queryByRole('toolbar', { name: 'Quick add keys' })).not.toBeInTheDocument()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Call' } })
    input.setSelectionRange(4, 4)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Type ^ (project)' }))
    expect(input).toHaveValue('Call ^')
    fireEvent.blur(input)
    expect(screen.queryByRole('toolbar', { name: 'Quick add keys' })).not.toBeInTheDocument()
  })

  it('shows no key row on the Mac', () => {
    const view = render(<AddTaskRow scope={{}} onCreate={vi.fn()} />)
    fireEvent.focus(view.getByRole('textbox', { name: 'Add task' }))
    expect(screen.queryByRole('toolbar', { name: 'Quick add keys' })).not.toBeInTheDocument()
  })

  it('turns dictated phrases into chips when they resolve, and adds the rest as words', async () => {
    const choose = vi.fn(async (trigger: string, name: string) => (trigger === '@' && name === 'Maya Lopez' ? 'person_maya' : ''))
    const dictation = { button: (_id: string, _label: string, apply: (text: string) => void) => <button type="button" onClick={() => apply('Order seeds for Maya Lopez in the Moon project due Friday tag spring')}>Dictate</button>, choose }
    const onCreate = vi.fn()
    const view = render(<AddTaskRow scope={{}} dictation={dictation} onCreate={onCreate} />)
    const input = view.getByRole('textbox', { name: 'Add task' })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Dictate' }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(choose).toHaveBeenCalledWith('@', 'Maya Lopez')
    expect(choose).toHaveBeenCalledWith('^', 'Moon')
    // The project did not resolve: its words stay. The person is a chip; due and tag became a date and #tag.
    expect(input).toHaveValue('Order seeds in the Moon project Friday #spring')
    expect(screen.getByRole('listitem', { name: 'Assignee Maya Lopez' })).toBeInTheDocument()
    expect(onCreate).not.toHaveBeenCalled()
  })

  it('shows the people popup as a tray on iPhone, and a tap on a row keeps the field focused', async () => {
    const onCreate = vi.fn()
    const view = render(<DeviceClassContext.Provider value="iphone"><AddTaskRow scope={{}} searches={searches} onCreate={onCreate} /></DeviceClassContext.Provider>)
    const input = view.getByRole('textbox', { name: 'Add task' })
    await type(input, 'Call @ma')
    const tray = screen.getByRole('dialog', { name: 'People' })
    expect(tray).toHaveClass('quick-add-tray')
    expect(fireEvent.pointerDown(tray)).toBe(false)
    // A touch on a row: its pointerdown chooses it (a prevented touch sends no click).
    fireEvent.pointerDown(screen.getByRole('option', { name: /Maya Lopez/ }))
    expect(screen.getByRole('listitem', { name: 'Assignee Maya Lopez' })).toBeInTheDocument()
  })
})

