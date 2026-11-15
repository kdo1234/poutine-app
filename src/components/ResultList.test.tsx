import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ResultList } from './ResultList'
import type { ComboboxListbox } from './comboboxKeys'

const commands = [
  { name: 'task', signature: '/task', description: 'Create a task' },
  { name: 'note', signature: '/note', description: 'Create a note' },
]

describe('ResultList', () => {
  it('renders a named listbox of option rows and reports the chosen item without taking focus', () => {
    const onSelect = vi.fn()
    render(
      <ResultList
        className="slash-command-menu"
        label="Slash commands"
        items={commands}
        itemKey={(command) => command.name}
        renderItem={(command) => <><strong>{command.signature}</strong><small>{command.description}</small></>}
        empty="No matching commands"
        onSelect={onSelect}
      />,
    )

    const list = screen.getByRole('listbox', { name: 'Slash commands' })
    expect(list).toHaveClass('slash-command-menu')
    const option = screen.getByRole('option', { name: /\/note/ })
    expect(option).toHaveClass('button-menu-row')
    const mouseDown = createEvent.mouseDown(option)
    fireEvent(option, mouseDown)
    expect(mouseDown.defaultPrevented).toBe(true)
    fireEvent.click(option)

    expect(onSelect).toHaveBeenCalledWith(commands[1], expect.any(Object))
  })

  const secondHighlighted: ComboboxListbox = {
    id: 'commands',
    highlightedIndex: 1,
    optionProps: (index) => ({ id: `commands-${index}`, role: 'option', 'aria-selected': index === 1, tabIndex: -1, onMouseEnter: () => {} }),
  }

  it('shows a disabled no-match row and marks the highlighted option', () => {
    const { rerender } = render(
      <ResultList items={[]} itemKey={(command: typeof commands[number]) => command.name} renderItem={(command) => command.signature} empty="No matching commands" emptyClassName="slash-command-empty" onSelect={() => {}} />,
    )
    expect(screen.getByRole('option', { name: 'No matching commands' })).toHaveAttribute('aria-disabled', 'true')

    rerender(
      <ResultList items={commands} itemKey={(command) => command.name} renderItem={(command) => command.signature} empty="No matching commands" combobox={secondHighlighted} onSelect={() => {}} />,
    )
    expect(screen.getByRole('option', { name: '/note' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('option', { name: '/note' })).toHaveClass('is-selected')
    expect(screen.getByRole('option', { name: '/task' })).toHaveAttribute('aria-selected', 'false')
    // The combobox owner's ids: the field's aria-activedescendant names the option, which is no Tab stop.
    expect(screen.getByRole('listbox')).toHaveAttribute('id', 'commands')
    expect(screen.getByRole('option', { name: '/note' })).toHaveAttribute('id', 'commands-1')
    expect(screen.getByRole('option', { name: '/note' })).toHaveAttribute('tabindex', '-1')
  })
})
