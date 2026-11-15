import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NavigationInnerProvider } from '../app/contexts/NavigationContextHooks'
import type { NavigationApi } from '../app/contexts/NavigationContextTypes'
import { useAppShellForwardRefs } from '../app/useAppShellForwardRefs'
import { ObjectLinkMenuListener } from './ObjectLinkMenuListener'
import { at } from '../test/at';
import { objectActionSpies } from '../test/objectActions.testkit'

function renderLinks() {
  const openObjectLinkMenu = vi.fn<NavigationApi['openObjectLinkMenu']>()
  const { navActions, open } = objectActionSpies()
  const onClick = vi.fn()
  render(
    <NavigationInnerProvider value={{ openObjectLinkMenu, navActions } as unknown as NavigationApi}>
      <ObjectLinkMenuListener />
      <div className="markdown-body-content" onClick={onClick}>
        <a href="poutine://object/task_abcd1234">Water <em>plants</em></a>
        <a href="about:blank" data-object-id="note_abcd1234">Garden note</a>
        <a href="poutine://object/task_abcd1234?vault=other">Other vault</a>
        <a href="https://example.com">Web</a>
      </div>
    </NavigationInnerProvider>,
  )
  return { openObjectLinkMenu, open, onClick }
}

afterEach(() => vi.useRealTimers())

describe('ObjectLinkMenuListener (item 79c)', () => {
  it('a right-click on a markdown object link shows the object menu, whose open rows open it with their placement', () => {
    const { openObjectLinkMenu, open: openSpy } = renderLinks()
    const anchor = screen.getByText('Water').closest('a')!
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 6 })
    fireEvent(screen.getByText('plants'), event)
    expect(openObjectLinkMenu).toHaveBeenCalledTimes(1)
    const [menuEvent, target, open] = at(openObjectLinkMenu.mock.calls, 0)
    expect(menuEvent).toMatchObject({ clientX: 5, clientY: 6, currentTarget: anchor })
    // The menu's preventDefault reaches the DOM event, so no system menu opens over it.
    menuEvent.preventDefault()
    expect(event.defaultPrevented).toBe(true)
    expect(target).toEqual({ kind: 'task', id: 'task_abcd1234', title: 'Water plants' })
    open('same-group')
    expect(openSpy).toHaveBeenCalledWith({ kind: 'task', id: 'task_abcd1234', mode: 'same-group' })
    fireEvent.contextMenu(screen.getByText('Garden note'))
    expect(at(openObjectLinkMenu.mock.calls, 1)[1]).toEqual({ kind: 'note', id: 'note_abcd1234', title: 'Garden note' })
  })

  it('leaves another vault\'s link, a web link and a menu another owner opened alone', () => {
    const { openObjectLinkMenu } = renderLinks()
    fireEvent.contextMenu(screen.getByText('Other vault'))
    fireEvent.contextMenu(screen.getByText('Web'))
    const handled = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    handled.preventDefault()
    fireEvent(screen.getByText('Garden note'), handled)
    expect(openObjectLinkMenu).not.toHaveBeenCalled()
  })

  it('an iPad long-press on an object link shows its menu and swallows the click that ends it', () => {
    vi.useFakeTimers()
    const { openObjectLinkMenu, onClick } = renderLinks()
    const anchor = screen.getByText('Garden note')
    fireEvent.pointerDown(anchor, { button: 0, clientX: 20, clientY: 30, pointerId: 1, pointerType: 'touch' })
    act(() => { vi.advanceTimersByTime(425) })
    expect(openObjectLinkMenu).toHaveBeenCalledTimes(1)
    expect(at(openObjectLinkMenu.mock.calls, 0)[0]).toMatchObject({ clientX: 20, clientY: 30, currentTarget: anchor })
    fireEvent.pointerUp(anchor, { pointerId: 1, pointerType: 'touch' })
    fireEvent.click(anchor)
    expect(onClick).not.toHaveBeenCalled()
    fireEvent.click(anchor)
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})

describe('openObjectLinkMenu (useAppShellForwardRefs)', () => {
  it('opens the object context menu for the link, Open running a new group and the open rows the link\'s opener', () => {
    const { result } = renderHook(() => useAppShellForwardRefs())
    const openMenu = vi.fn()
    result.current.openObjectContextMenuRef.current = openMenu
    const open = vi.fn()
    const event = { clientX: 1, clientY: 2, currentTarget: document.body, preventDefault: () => {}, stopPropagation: () => {} }
    result.current.openObjectLinkMenu(event, { kind: 'task', id: 'task_abcd1234', title: 'Water plants' }, open)
    const [menuEvent, item] = at(openMenu.mock.calls, 0)
    expect(menuEvent).toBe(event)
    expect(item).toMatchObject({ kind: 'task', id: 'task_abcd1234', title: 'Water plants', onOpenWithMode: open })
    item.onClick()
    expect(open).toHaveBeenCalledWith('new-group')
  })
})
