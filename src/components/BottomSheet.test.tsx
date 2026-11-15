import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserViewShouldBeVisible } from '../app/browserPanelModel'
import { isNativeOverlayOpen, resetNativeOverlayRegistryForTests } from '../app/nativeOverlayRegistry'
import { chatToolByName } from '../domain/chatToolDefinitions'
import { presentChatToolApproval, resetChatToolApprovalHostForTests } from '../platform/chatToolApprovalHost'
import { chatToolApprovalGate } from '../services/chatToolWrite'
import { BottomSheet } from './BottomSheet'
import { chatToolApprovalRearmMs } from './ChatToolApprovalDialog'
import { motionExitDurationMs } from './motionHooks'

const loadedBrowser = { available: true, historyOpen: false, url: 'https://example.com/', blockedUrl: '' }

afterEach(() => {
  vi.useRealTimers()
  resetNativeOverlayRegistryForTests()
  chatToolApprovalGate.releaseAll()
  resetChatToolApprovalHostForTests()
  cleanup()
  document.body.replaceChildren()
})

function documentEscape(): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  act(() => { document.dispatchEvent(event) })
  return event
}

describe('BottomSheet', () => {
  it('stays open when the sheet itself is pressed, with or without the dismiss gesture', () => {
    for (const dismissGesture of [false, true]) {
      const onClose = vi.fn()
      const { unmount } = render(
        <div className="app-shell">
          <BottomSheet open title="Sheet" dismissGesture={dismissGesture} onClose={onClose}>
            <textarea aria-label="Field" />
          </BottomSheet>
        </div>,
      )
      fireEvent.pointerDown(screen.getByRole('textbox', { name: 'Field' }))
      expect(onClose, `dismissGesture=${dismissGesture}`).not.toHaveBeenCalled()
      fireEvent.pointerDown(screen.getByRole('presentation'))
      expect(onClose).toHaveBeenCalledTimes(1)
      unmount()
    }
  })

  it('registers a native overlay while open so the browser view hides, and releases it when closed', () => {
    const view = render(
      <div className="app-shell">
        <BottomSheet open={false} title="Sheet" onClose={() => undefined}>
          <p>Body</p>
        </BottomSheet>
      </div>,
    )
    expect(isNativeOverlayOpen()).toBe(false)
    expect(browserViewShouldBeVisible({ ...loadedBrowser, overlayOpen: isNativeOverlayOpen() })).toBe(true)

    view.rerender(
      <div className="app-shell">
        <BottomSheet open title="Sheet" onClose={() => undefined}>
          <p>Body</p>
        </BottomSheet>
      </div>,
    )
    expect(isNativeOverlayOpen()).toBe(true)
    expect(browserViewShouldBeVisible({ ...loadedBrowser, overlayOpen: isNativeOverlayOpen() })).toBe(false)

    view.unmount()
    expect(isNativeOverlayOpen()).toBe(false)
    expect(browserViewShouldBeVisible({ ...loadedBrowser, overlayOpen: isNativeOverlayOpen() })).toBe(true)
  })

  it('keeps the browser view hidden until the sheet finishes closing', () => {
    vi.useFakeTimers()
    const view = render(
      <div className="app-shell">
        <BottomSheet open title="Sheet" onClose={() => undefined}>
          <p>Body</p>
        </BottomSheet>
      </div>,
    )
    expect(browserViewShouldBeVisible({ ...loadedBrowser, overlayOpen: isNativeOverlayOpen() })).toBe(false)
    view.rerender(
      <div className="app-shell">
        <BottomSheet open={false} title="Sheet" onClose={() => undefined}>
          <p>Body</p>
        </BottomSheet>
      </div>,
    )
    expect(isNativeOverlayOpen()).toBe(true)
    act(() => { vi.advanceTimersByTime(motionExitDurationMs) })
    expect(isNativeOverlayOpen()).toBe(false)
    expect(browserViewShouldBeVisible({ ...loadedBrowser, overlayOpen: isNativeOverlayOpen() })).toBe(true)
  })

  it('closes on a document Escape, focuses the sheet, and holds the page out of the tab order', () => {
    const onClose = vi.fn()
    const page = document.createElement('button')
    page.textContent = 'Page'
    document.body.append(page)
    render(
      <div className="app-shell">
        <BottomSheet open title="Sheet" onClose={onClose}>
          <button type="button">Inside</button>
        </BottomSheet>
      </div>,
    )
    const dialog = screen.getByRole('dialog', { name: 'Sheet' })
    expect(dialog).toHaveFocus()
    expect(page).toHaveAttribute('inert')
    expect(screen.getByRole('button', { name: 'Inside' }).closest('[inert]')).toBeNull()

    const sawWindow = vi.fn()
    window.addEventListener('keydown', sawWindow)
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    act(() => { document.dispatchEvent(enter) })
    expect(enter.defaultPrevented).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
    expect(sawWindow).toHaveBeenCalledTimes(1)

    const escape = documentEscape()
    expect(escape.defaultPrevented).toBe(true)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(sawWindow).toHaveBeenCalledTimes(1)
    window.removeEventListener('keydown', sawWindow)
  })

  it('leaves focus on a field the sheet already focused', () => {
    render(
      <div className="app-shell">
        <BottomSheet open title="Sheet" onClose={() => undefined}>
          <input aria-label="Note" autoFocus />
        </BottomSheet>
      </div>,
    )
    expect(screen.getByRole('textbox', { name: 'Note' })).toHaveFocus()
    expect(screen.getByRole('dialog', { name: 'Sheet' })).not.toHaveFocus()
  })

  it('releases the page, its keys and focus as soon as the sheet starts closing, while it animates out', () => {
    vi.useFakeTimers()
    const onClose = vi.fn()
    const page = document.createElement('button')
    page.textContent = 'Page'
    document.body.append(page)
    page.focus()
    const view = render(
      <div className="app-shell">
        <BottomSheet open title="Sheet" onClose={onClose}>
          <p>Body</p>
        </BottomSheet>
      </div>,
    )
    expect(page).toHaveAttribute('inert')
    view.rerender(
      <div className="app-shell">
        <BottomSheet open={false} title="Sheet" onClose={onClose}>
          <p>Body</p>
        </BottomSheet>
      </div>,
    )
    // Still on screen (exit motion), but the page takes keys and focus again at once.
    expect(document.querySelector('.bottom-sheet-frame')).toBeInTheDocument()
    expect(page).not.toHaveAttribute('inert')
    expect(page).toHaveFocus()
    expect(documentEscape().defaultPrevented).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(motionExitDurationMs) })
    expect(document.querySelector('.bottom-sheet-frame')).toBeNull()
  })

  it('does not deny a write that is already up when a later sheet handles document Escape', async () => {
    vi.useFakeTimers()
    const shell = document.createElement('div')
    shell.className = 'app-shell'
    const page = document.createElement('button')
    page.textContent = 'Page'
    shell.append(page)
    document.body.append(shell)
    const update = chatToolByName('update_object')!
    const pending = chatToolApprovalGate.submit(update, { id: 'note_1', fields: { body: 'x' } }, { kind: 'note', path: 'note/note_1.md', label: 'Notes' })
    await act(async () => { presentChatToolApproval(pending) })
    expect(page).toHaveAttribute('inert')
    expect(screen.getByRole('button', { name: 'Deny' }).closest('[inert]')).toBeNull()

    const onClose = vi.fn()
    const sheet = render(
      <BottomSheet open title="Capture" onClose={onClose}>
        <button type="button">Inside</button>
      </BottomSheet>,
    )
    expect(page).toHaveAttribute('inert')
    expect(screen.getByRole('button', { name: 'Deny', hidden: true }).closest('[inert]')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Inside' }).closest('[inert]')).toBeNull()
    const escape = documentEscape()
    expect(escape.defaultPrevented).toBe(true)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(await Promise.race([pending.decision, Promise.resolve('pending' as const)])).toBe('pending')

    sheet.unmount()
    expect(page).toHaveAttribute('inert')
    expect(screen.getByRole('button', { name: 'Deny' }).closest('[inert]')).toBeNull()
    // The dialog ignores Escape until it re-arms (FR41).
    await act(async () => { await vi.advanceTimersByTimeAsync(chatToolApprovalRearmMs) })
    documentEscape()
    await expect(pending.decision).resolves.toBe('deny')
  })
})
