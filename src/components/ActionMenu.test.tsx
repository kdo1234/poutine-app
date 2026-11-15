import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { ActionMenu, ActionMenuSheet, type ActionMenuEntry } from './ActionMenu'
import { MenuItem } from './FormAtoms'

function entries(run: (id: string) => void): ActionMenuEntry[] {
  return [
    { id: 'tab.close', label: 'Close Tab', shortcut: '⌘W', keyShortcuts: 'Meta+W', group: 'close', onSelect: () => run('tab.close') },
    { id: 'tab.closeOthers', label: 'Close Other Tabs', hint: '⌘-click', group: 'close', onSelect: () => run('tab.closeOthers') },
    { id: 'panel.raw', label: 'Show Raw', group: 'view', disabledReason: 'This object has no file', onSelect: () => run('panel.raw') },
    { id: 'object.delete', label: 'Delete', group: 'danger', danger: true, onSelect: () => run('object.delete') },
  ]
}

describe('ActionMenu (item 77 M1)', () => {
  it('renders entries as menu items with a separator between groups, the shortcut hint and the disabled reason', () => {
    render(<ActionMenu aria-label="Tab" anchorRect={{ left: 0, top: 0, width: 0, height: 0 }} entries={entries(() => {})} onDismiss={() => {}} />)
    const menu = screen.getByRole('menu', { name: 'Tab' })
    expect(menu.querySelectorAll('[role="separator"]')).toHaveLength(2)
    const close = screen.getByRole('menuitem', { name: 'Close Tab' })
    expect(close).toHaveAttribute('aria-keyshortcuts', 'Meta+W')
    expect(close.querySelector('.menu-item-shortcut')).toHaveTextContent('⌘W')
    const others = screen.getByRole('menuitem', { name: 'Close Other Tabs' })
    expect(others.querySelector('.menu-item-shortcut')).toHaveTextContent('⌘-click')
    expect(others).not.toHaveAttribute('aria-keyshortcuts')
    const raw = screen.getByRole('menuitem', { name: 'Show Raw' })
    expect(raw).toBeDisabled()
    expect(raw).toHaveAttribute('title', 'This object has no file')
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveClass('button-menu-row-danger')
  })

  it('closes the menu before the picked action runs', () => {
    const order: string[] = []
    render(<ActionMenu aria-label="Tab" anchorRect={{ left: 0, top: 0, width: 0, height: 0 }} entries={entries((id) => order.push(id))} onDismiss={() => order.push('dismiss')} />)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Close Other Tabs' }))
    expect(order).toEqual(['dismiss', 'tab.closeOthers'])
  })

  it('takes focus on its first item and gives it back to the invoker on Escape (Z3)', () => {
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>More actions</button>
          {open ? (
            <ActionMenuSheet active onEscape={() => setOpen(false)} aria-label="Panel">
              <MenuItem onClick={() => {}}>Pin</MenuItem>
              <MenuItem onClick={() => {}}>History</MenuItem>
            </ActionMenuSheet>
          ) : null}
        </>
      )
    }
    render(<Harness />)
    const invoker = screen.getByRole('button', { name: 'More actions' })
    invoker.focus()
    fireEvent.click(invoker)
    expect(screen.getByRole('menuitem', { name: 'Pin' })).toHaveFocus()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'ArrowDown' })
    expect(screen.getByRole('menuitem', { name: 'History' })).toHaveFocus()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(invoker).toHaveFocus()
  })
})
