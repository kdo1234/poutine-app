import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NavigationInnerProvider } from '../app/contexts/NavigationContextHooks'
import type { NavigationApi } from '../app/contexts/NavigationContextTypes'
import { resolvedObjectReference } from '../domain/objectReferences'
import { ObjectReferenceDisplay } from './ObjectReferenceDisplay'
import { at } from '../test/at';

function renderLink(onOpen = vi.fn(), openObjectLinkMenu: NavigationApi['openObjectLinkMenu'] | null = vi.fn(), kind: 'task' | 'day' = 'task') {
  const link = <ObjectReferenceDisplay reference={resolvedObjectReference(kind, kind === 'day' ? '2026-10-31' : 'task_abcd1234', 'Water plants')} ariaLabel="Water plants" onOpen={onOpen} />
  render(openObjectLinkMenu ? <NavigationInnerProvider value={{ openObjectLinkMenu } as unknown as NavigationApi}>{link}</NavigationInnerProvider> : link)
  return { onOpen, openObjectLinkMenu, button: screen.getByRole('button', { name: 'Water plants' }) }
}

afterEach(() => vi.useRealTimers())

describe('useObjectLink (item 79c, UI-2)', () => {
  it('a click opens through the click mapping, a middle-click in the same group in the background', () => {
    const { onOpen, button } = renderLink()
    fireEvent.click(button)
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'task_abcd1234' }), 'new-group')
    fireEvent.click(button, { metaKey: true })
    expect(onOpen).toHaveBeenLastCalledWith(expect.anything(), 'same-group-background')
    fireEvent.click(button, { metaKey: true, shiftKey: true })
    expect(onOpen).toHaveBeenLastCalledWith(expect.anything(), 'same-group')
    fireEvent.click(button, { altKey: true })
    expect(onOpen).toHaveBeenLastCalledWith(expect.anything(), 'replace-current')
    fireEvent(button, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))
    expect(onOpen).toHaveBeenLastCalledWith(expect.anything(), 'same-group-background')
    expect(onOpen).toHaveBeenCalledTimes(5)
  })

  it('a right-click shows the object menu, whose open rows run the link\'s opener with their placement', () => {
    const { onOpen, openObjectLinkMenu, button } = renderLink()
    fireEvent.contextMenu(button, { clientX: 12, clientY: 34 })
    expect(openObjectLinkMenu).toHaveBeenCalledTimes(1)
    const [event, target, open] = at(vi.mocked(openObjectLinkMenu!).mock.calls, 0)
    expect(event).toMatchObject({ clientX: 12, clientY: 34 })
    expect(target).toEqual({ kind: 'task', id: 'task_abcd1234', title: 'Water plants' })
    open('replace-current')
    expect(onOpen).toHaveBeenLastCalledWith(expect.anything(), 'replace-current')
  })

  it('an iPad long-press shows the menu at the press, over the pressed element, and swallows the click that ends it', () => {
    vi.useFakeTimers()
    const { onOpen, openObjectLinkMenu, button } = renderLink()
    fireEvent.pointerDown(button, { button: 0, clientX: 50, clientY: 60, pointerId: 1, pointerType: 'touch' })
    act(() => { vi.advanceTimersByTime(425) })
    expect(openObjectLinkMenu).toHaveBeenCalledTimes(1)
    const [event, target] = at(vi.mocked(openObjectLinkMenu!).mock.calls, 0)
    expect(event).toMatchObject({ clientX: 50, clientY: 60 })
    expect(button.contains(event.currentTarget as Node)).toBe(true)
    expect(target.id).toBe('task_abcd1234')
    fireEvent.pointerUp(button, { pointerId: 1, pointerType: 'touch' })
    fireEvent.click(button)
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('without a navigation provider the link only opens', () => {
    const plain = renderLink(vi.fn(), null)
    fireEvent.contextMenu(plain.button)
    fireEvent.click(plain.button)
    expect(plain.onOpen).toHaveBeenCalledTimes(1)
  })

  it('a day has no object menu', () => {
    const { openObjectLinkMenu, button } = renderLink(vi.fn(), vi.fn(), 'day')
    fireEvent.contextMenu(button)
    expect(openObjectLinkMenu).not.toHaveBeenCalled()
  })
})
