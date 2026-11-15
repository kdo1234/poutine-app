import { fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { describe, expect, it } from 'vitest'
import { createRovingTypeAhead, rovingIndexForKey, useRovingGroup } from './rovingFocus'

describe('rovingIndexForKey', () => {
  it.each([
    ['ArrowDown', 1, false, 2],
    ['ArrowDown', 3, false, 3],
    ['ArrowDown', 3, true, 0],
    ['ArrowUp', 0, false, 0],
    ['ArrowUp', 0, true, 3],
    ['ArrowUp', -1, false, 3],
    ['ArrowDown', -1, false, 0],
    ['Home', 2, false, 0],
    ['End', 0, false, 3],
    ['ArrowRight', 1, false, null],
    ['a', 1, false, null],
  ] as const)('%s from %i (wrap %s) in a vertical group of 4 is %s', (key, current, wrap, expected) => {
    expect(rovingIndexForKey({ key }, current, 4, { orientation: 'vertical', wrap })).toBe(expected)
  })

  it('never moves on a modified arrow, and allows Shift (a range move)', () => {
    expect(rovingIndexForKey({ key: 'ArrowDown', metaKey: true }, 0, 4, { orientation: 'vertical' })).toBeNull()
    expect(rovingIndexForKey({ key: 'ArrowDown', altKey: true }, 0, 4, { orientation: 'vertical' })).toBeNull()
    expect(rovingIndexForKey({ key: 'ArrowDown', shiftKey: true }, 0, 4, { orientation: 'vertical' })).toBe(1)
    expect(rovingIndexForKey({ key: 'ArrowRight' }, 0, 4, { orientation: 'horizontal' })).toBe(1)
  })

  it('type-ahead jumps to the next label starting with the typed text, and ignores a miss', () => {
    const typeAhead = createRovingTypeAhead()
    const labels = ['Chats', 'People', 'Projects', 'Tasks']
    expect(typeAhead({ key: 'p', timeStamp: 0 }, labels, 0)).toBe(1)
    expect(typeAhead({ key: 'r', timeStamp: 100 }, labels, 1)).toBe(2)
    expect(typeAhead({ key: 'z', timeStamp: 2000 }, labels, 2)).toBeNull()
    expect(typeAhead({ key: ' ', timeStamp: 3000 }, labels, 2)).toBeNull()
  })
})

function Group({ withExtra = false }: { withExtra?: boolean }) {
  const ref = useRef<HTMLElement | null>(null)
  const [disabled, setDisabled] = useState(false)
  useRovingGroup(ref, { orientation: 'vertical', typeAhead: true })
  return (
    <>
      <button type="button" onClick={() => setDisabled((current) => !current)}>Toggle</button>
      <nav ref={ref} aria-label="Sidebar">
        <div data-roving-row><button type="button">Chats</button><button type="button">New chat</button></div>
        <div data-roving-row><button type="button" disabled={disabled}>People</button><button type="button">New person</button></div>
        <div data-roving-row><button type="button">Projects</button></div>
        <button type="button" tabIndex={-1}>Hidden helper</button>
        <div role="menu"><button type="button">Menu row</button></div>
        <input aria-label="Field" />
        {withExtra ? <div data-roving-row><button type="button">Tasks</button></div> : null}
      </nav>
    </>
  )
}

describe('useRovingGroup', () => {
  const button = (name: string) => screen.getByRole('button', { name, hidden: true })

  it('makes the group one Tab stop: Up/Down move between rows, Left/Right inside a row (KF11)', () => {
    render(<Group />)
    expect(['Chats', 'New chat', 'People', 'New person', 'Projects'].map((name) => button(name).tabIndex)).toEqual([0, -1, -1, -1, -1])
    // A control its own owner took out of the Tab order, a nested menu and a field stay out of the roving.
    expect(button('Hidden helper').tabIndex).toBe(-1)
    expect(button('Menu row').tabIndex).toBe(0)
    expect(screen.getByRole('textbox', { name: 'Field' }).tabIndex).toBe(0)
    button('Chats').focus()
    fireEvent.keyDown(button('Chats'), { key: 'ArrowDown' })
    expect(button('People')).toHaveFocus()
    expect(['Chats', 'People'].map((name) => button(name).tabIndex)).toEqual([-1, 0])
    fireEvent.keyDown(button('People'), { key: 'ArrowRight' })
    expect(button('New person')).toHaveFocus()
    fireEvent.keyDown(button('New person'), { key: 'ArrowLeft' })
    expect(button('People')).toHaveFocus()
    fireEvent.keyDown(button('People'), { key: 'End' })
    expect(button('Projects')).toHaveFocus()
    fireEvent.keyDown(button('Projects'), { key: 'ArrowDown' })
    expect(button('Projects')).toHaveFocus()
    fireEvent.keyDown(button('Projects'), { key: 'Home' })
    expect(button('Chats')).toHaveFocus()
    fireEvent.keyDown(button('Chats'), { key: 'p', timeStamp: 10 })
    expect(button('People')).toHaveFocus()
  })

  it('hands the Tab stop on when its holder is disabled, and takes in rows mounted later', async () => {
    const { rerender } = render(<Group />)
    button('People').focus()
    expect(button('People').tabIndex).toBe(0)
    fireEvent.click(button('Toggle'))
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(button('Chats').tabIndex).toBe(0)
    rerender(<Group withExtra />)
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(button('Tasks').tabIndex).toBe(-1)
  })

  it('leaves the arrows to a text field inside the group', () => {
    render(<Group />)
    const field = screen.getByRole('textbox', { name: 'Field' })
    field.focus()
    fireEvent.keyDown(field, { key: 'ArrowUp' })
    expect(field).toHaveFocus()
  })
})
