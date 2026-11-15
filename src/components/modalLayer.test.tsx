import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AnchoredPopover } from './AnchoredPopover'
import { CenteredPopup } from './CenteredPopup'
import { MenuItem } from './FormAtoms'
import { holdAppInert } from './holdAppInert'
import { appKeysSuspended, focusOpenedTabPanel, openOverlayLayer } from './modalLayer'

function press(target: EventTarget, init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  act(() => { target.dispatchEvent(event) })
  return event
}

function Invoked({ children }: { children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="app-shell">
      <button type="button" onClick={() => setOpen(true)}>Tasks</button>
      <button type="button">Last</button>
      {open ? children(() => setOpen(false)) : null}
    </div>
  )
}

const added: HTMLElement[] = []
afterEach(() => {
  for (const element of added.splice(0)) element.remove()
})

describe('modal owner (modalLayer.ts)', () => {
  it('keeps the app inert behind an upper dialog when the lower one closes first', () => {
    const app = document.createElement('div')
    const lower = document.createElement('div')
    const upper = document.createElement('div')
    const marked = document.createElement('div')
    marked.setAttribute('inert', '')
    added.push(app, lower, upper, marked)
    document.body.append(app, marked, lower, upper)
    const releaseLower = holdAppInert(lower)
    const releaseUpper = holdAppInert(upper)
    expect(app).toHaveAttribute('inert')
    expect(lower).toHaveAttribute('inert')
    releaseLower()
    lower.remove()
    releaseLower()
    expect(app).toHaveAttribute('inert')
    releaseUpper()
    expect(app).not.toHaveAttribute('inert')
    // An element someone else made inert is theirs to wake.
    expect(marked).toHaveAttribute('inert')
  })

  it('traps Tab, holds the app inert and suspends app keys while a dialog is open, then gives focus back to the invoker (KF1-KF3)', () => {
    render(
      <Invoked>
        {(close) => (
          <CenteredPopup open title="Palette" onClose={close}>
            <input aria-label="Search" autoFocus />
            <button type="button">Run</button>
          </CenteredPopup>
        )}
      </Invoked>,
    )
    const tasks = screen.getByRole('button', { name: 'Tasks' })
    tasks.focus()
    fireEvent.click(tasks)
    const search = screen.getByRole('textbox', { name: 'Search' })
    expect(search).toHaveFocus()
    expect(appKeysSuspended()).toBe(true)
    expect(screen.getByRole('button', { name: 'Last', hidden: true }).closest('[inert]')).not.toBeNull()

    // Shift+Tab from the first control wraps to the last one inside, never to the page, and back.
    const closeButton = screen.getByRole('button', { name: 'Close' })
    closeButton.focus()
    expect(press(closeButton, { key: 'Tab', shiftKey: true }).defaultPrevented).toBe(true)
    expect(screen.getByRole('button', { name: 'Run' })).toHaveFocus()
    expect(press(document.activeElement!, { key: 'Tab' }).defaultPrevented).toBe(true)
    expect(closeButton).toHaveFocus()
    expect(press(closeButton, { key: 'Tab' }).defaultPrevented).toBe(false)
    search.focus()

    press(search, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(appKeysSuspended()).toBe(false)
    expect(tasks).toHaveFocus()
  })

  it('gives focus to the invoker\'s nearest live ancestor when the invoker is gone', () => {
    const row = document.createElement('div')
    row.tabIndex = -1
    const button = document.createElement('button')
    row.append(button)
    document.body.append(row)
    added.push(row)
    const dialog = document.createElement('div')
    dialog.tabIndex = -1
    document.body.append(dialog)
    button.focus()
    const close = openOverlayLayer({ root: () => dialog, modal: true })
    expect(dialog).toHaveFocus()
    button.remove()
    dialog.remove()
    close()
    expect(row).toHaveFocus()
  })

  it.each([
    ['from outside the panel, into its tabpanel root', 'outside', 'panel'],
    ['on a field the panel focused itself', 'field', 'field'],
    ['on a dialog opened meanwhile', 'dialog', 'dialog'],
    ['where a press after the open put it', 'pressed', 'outside'],
  ] as const)('leaves focus after an open %s (49c)', async (_name, start, end) => {
    render(
      <>
        <button type="button">Sidebar row</button>
        <div className="workspace-tab-panel" role="tabpanel" aria-label="Opened" tabIndex={-1} data-panel-id="note:one">
          <input aria-label="Name" />
        </div>
        <div role="dialog" aria-label="Palette"><button type="button">Palette row</button></div>
      </>,
    )
    const elements = {
      outside: screen.getByRole('button', { name: 'Sidebar row' }),
      field: screen.getByRole('textbox', { name: 'Name' }),
      dialog: screen.getByRole('button', { name: 'Palette row' }),
      panel: screen.getByRole('tabpanel', { name: 'Opened' }),
    }
    elements[start === 'pressed' ? 'outside' : start].focus()

    focusOpenedTabPanel('note:one')
    if (start === 'pressed') fireEvent.pointerDown(elements.outside)
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)))

    expect(elements[end]).toHaveFocus()
  })

  it('closes only the topmost layer on one Escape (KF8)', () => {
    const onClose = vi.fn()
    const onDismiss = vi.fn()
    function Nested() {
      return (
        <div className="app-shell">
          <CenteredPopup open title="Dialog" onClose={onClose}>
            <AnchoredPopover anchorRect={{ left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 }} onDismiss={onDismiss}>
              <button type="button">Inside</button>
            </AnchoredPopover>
          </CenteredPopup>
        </div>
      )
    }
    render(<Nested />)
    const escape = press(document.activeElement ?? document, { key: 'Escape' })
    expect(escape.defaultPrevented).toBe(true)
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('ignores Enter and Escape that belong to an IME composition (KF4)', () => {
    const onClose = vi.fn()
    render(<div className="app-shell"><CenteredPopup open title="Quick Entry" onClose={onClose}><input aria-label="Text" autoFocus /></CenteredPopup></div>)
    const field = screen.getByRole('textbox', { name: 'Text' })
    expect(press(field, { key: 'Escape', isComposing: true }).defaultPrevented).toBe(false)
    expect(press(field, { key: 'Escape', keyCode: 229 }).defaultPrevented).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
    press(field, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('focuses a menu\'s first item without the keyboard ring when a pointer opened it, with it when a key did', () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    render(
      <Invoked>
        {(close) => (
          <AnchoredPopover role="menu" aria-label="Tab" anchorRect={{ left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 }} onDismiss={close}>
            <MenuItem onClick={close}>Close</MenuItem>
          </AnchoredPopover>
        )}
      </Invoked>,
    )
    const tasks = screen.getByRole('button', { name: 'Tasks' })
    // Typed first, then clicked: the click decides.
    press(document.body, { key: 'a' })
    fireEvent.pointerDown(tasks)
    fireEvent.click(tasks)
    expect(focus).toHaveBeenLastCalledWith({ focusVisible: false })
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()

    press(tasks, { key: 'Enter' })
    fireEvent.click(tasks)
    expect(screen.getByRole('menuitem', { name: 'Close' })).toHaveFocus()
    expect(focus).toHaveBeenLastCalledWith({ focusVisible: true })
    focus.mockRestore()
  })

  it('leaves focus in the text being typed when a tap opens a text toolbar\'s menu, so the on-screen keyboard stays up; a mouse, or another menu, still moves in', () => {
    const tap = (target: Element, pointerType: string) => target.dispatchEvent(Object.assign(new Event('pointerdown', { bubbles: true }), { pointerType }))
    for (const [pointerType, keepTextFocusOnTouch] of [['touch', true], ['mouse', true], ['touch', false]] as const) {
      const { unmount } = render(
        <>
          <textarea aria-label="Note" />
          <Invoked>
            {(close) => (
              <AnchoredPopover role="menu" aria-label="Format" keepTextFocusOnTouch={keepTextFocusOnTouch} anchorRect={{ left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 }} onDismiss={close}>
                <MenuItem onClick={close}>Bold</MenuItem>
              </AnchoredPopover>
            )}
          </Invoked>
        </>,
      )
      const note = screen.getByRole('textbox', { name: 'Note' })
      note.focus()
      const tasks = screen.getByRole('button', { name: 'Tasks' })
      tap(tasks, pointerType)
      fireEvent.click(tasks)
      expect(screen.getByRole('menu', { name: 'Format' })).toBeInTheDocument()
      if (pointerType === 'touch' && keepTextFocusOnTouch) expect(note).toHaveFocus()
      else expect(screen.getByRole('menuitem', { name: 'Bold' })).toHaveFocus()
      unmount()
    }
  })

  it('opens a menu on its first item, moves with arrows, Home/End and type-ahead, and Escape refocuses the invoker (KF9)', () => {
    render(
      <Invoked>
        {(close) => (
          <AnchoredPopover role="menu" aria-label="Tab" anchorRect={{ left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 }} onDismiss={close}>
            <MenuItem>Open</MenuItem>
            <MenuItem disabled>Pin</MenuItem>
            <MenuItem>Close Tab</MenuItem>
            <MenuItem>Duplicate</MenuItem>
          </AnchoredPopover>
        )}
      </Invoked>,
    )
    const tasks = screen.getByRole('button', { name: 'Tasks' })
    tasks.focus()
    fireEvent.click(tasks)
    const item = (name: string) => screen.getByRole('menuitem', { name })
    expect(item('Open')).toHaveFocus()
    press(document.activeElement!, { key: 'ArrowDown' })
    expect(item('Close Tab')).toHaveFocus()
    press(document.activeElement!, { key: 'End' })
    expect(item('Duplicate')).toHaveFocus()
    press(document.activeElement!, { key: 'ArrowDown' })
    expect(item('Open')).toHaveFocus()
    press(document.activeElement!, { key: 'ArrowUp' })
    expect(item('Duplicate')).toHaveFocus()
    press(document.activeElement!, { key: 'Home' })
    press(document.activeElement!, { key: 'c' })
    expect(item('Close Tab')).toHaveFocus()
    press(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(tasks).toHaveFocus()
  })

  it('gives focus back with a ring only after a key close; a pointer close marks the target and draws none', () => {
    const renderMenu = () => render(
      <Invoked>
        {(close) => (
          <AnchoredPopover role="menu" aria-label="Model" anchorRect={{ left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 }} onDismiss={close}>
            <MenuItem onClick={close}>Opus</MenuItem>
          </AnchoredPopover>
        )}
      </Invoked>,
    )
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    try {
      // Opened and closed with the mouse (click on an item): no ring, and the target is marked until it blurs.
      const first = renderMenu()
      const tasks = screen.getByRole('button', { name: 'Tasks' })
      fireEvent.pointerDown(tasks)
      tasks.focus()
      fireEvent.click(tasks)
      focus.mockClear()
      const item = screen.getByRole('menuitem', { name: 'Opus' })
      fireEvent.pointerDown(item)
      fireEvent.click(item)
      expect(tasks).toHaveFocus()
      expect(focus.mock.calls.at(-1)?.[0]).toEqual({ focusVisible: false })
      expect(tasks).toHaveAttribute('data-pointer-focus')
      press(tasks, { key: 'Tab' })
      expect(tasks).not.toHaveAttribute('data-pointer-focus')
      first.unmount()
      // Opened with the mouse, closed with Escape: a key close draws the ring.
      const second = renderMenu()
      const mid = screen.getByRole('button', { name: 'Tasks' })
      fireEvent.pointerDown(mid)
      mid.focus()
      fireEvent.click(mid)
      focus.mockClear()
      press(document.activeElement!, { key: 'Escape' })
      expect(mid).toHaveFocus()
      expect(focus.mock.calls.at(-1)?.[0]).toEqual({ focusVisible: true })
      expect(mid).not.toHaveAttribute('data-pointer-focus')
      second.unmount()
      // Opened from the keyboard, closed with Escape: the ring shows.
      renderMenu()
      const again = screen.getByRole('button', { name: 'Tasks' })
      again.focus()
      press(again, { key: 'Enter' })
      fireEvent.click(again)
      focus.mockClear()
      press(document.activeElement!, { key: 'Escape' })
      expect(again).toHaveFocus()
      expect(focus.mock.calls.at(-1)?.[0]).toEqual({ focusVisible: true })
    } finally {
      focus.mockRestore()
    }
  })
})
