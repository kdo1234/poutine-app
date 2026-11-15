import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { motionExitDurationMs } from './motionHooks'
import { CenteredPopup } from './CenteredPopup'

afterEach(() => {
  vi.useRealTimers()
})

describe('CenteredPopup', () => {
  it('renders an accessible dialog with shared popup classes', () => {
    render(<CenteredPopup open title="Pair" onClose={vi.fn()}>Body</CenteredPopup>)

    expect(screen.getByRole('dialog', { name: 'Pair' })).toHaveClass('popup-frame', 'popup-frame-md')
    expect(screen.getByText('Body')).toBeInTheDocument()
  })

  it('closes on Escape wherever focus is inside the dialog, unless the focused control handled Escape itself', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(
      <CenteredPopup open title="Quick Entry" onClose={onClose}>
        <button type="button">Task</button>
        <textarea aria-label="Text" onKeyDown={(event) => { if (event.key === 'Escape') event.preventDefault() }} />
      </CenteredPopup>,
    )

    await user.click(screen.getByRole('button', { name: 'Task' }))
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('textbox', { name: 'Text' }))
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes from the backdrop and close button, but not from inside content', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<CenteredPopup open title="Pair" onClose={onClose}><button type="button">Inside</button></CenteredPopup>)

    await user.click(screen.getByRole('button', { name: 'Inside' }))
    expect(onClose).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('presentation'))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('cancels backdrop pointerdown and dismisses on click, once', () => {
    const onClose = vi.fn()
    render(<CenteredPopup open title="Pair" onClose={onClose}><button type="button">Inside</button></CenteredPopup>)
    const backdrop = screen.getByRole('presentation')

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Inside' }))
    fireEvent.pointerUp(screen.getByRole('button', { name: 'Inside' }))
    fireEvent.click(screen.getByRole('button', { name: 'Inside' }))
    expect(onClose).not.toHaveBeenCalled()

    const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true })
    backdrop.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.pointerUp(backdrop)
    fireEvent.click(backdrop)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('dismisses from a click when no pointerup preceded it', () => {
    const onClose = vi.fn()
    render(<CenteredPopup open title="Pair" onClose={onClose}>Body</CenteredPopup>)
    fireEvent.click(screen.getByRole('presentation'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('gives the app back its focus, keys and input as soon as it starts closing (a palette choice loses no keystroke)', () => {
    vi.useFakeTimers()
    const field = document.createElement('input')
    field.setAttribute('aria-label', 'Address')
    document.body.append(field)
    field.focus()
    const view = render(<CenteredPopup open title="Palette" onClose={vi.fn()}><input aria-label="Search" autoFocus /></CenteredPopup>)
    expect(field).toHaveAttribute('inert')
    view.rerender(<CenteredPopup open={false} title="Palette" onClose={vi.fn()}><input aria-label="Search" /></CenteredPopup>)
    expect(document.querySelector('.popup-frame')).toBeInTheDocument()
    expect(field).not.toHaveAttribute('inert')
    expect(field).toHaveFocus()
    act(() => { vi.advanceTimersByTime(motionExitDurationMs) })
    field.remove()
  })

  it('stays mounted during exit motion and unmounts afterward', async () => {
    vi.useFakeTimers()
    const { rerender } = render(<CenteredPopup open title="Pair" onClose={vi.fn()}>Body</CenteredPopup>)

    rerender(<CenteredPopup open={false} title="Pair" onClose={vi.fn()}>Body</CenteredPopup>)
    expect(document.querySelector('[role="dialog"][aria-label="Pair"]')).toHaveAttribute('aria-hidden', 'true')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(motionExitDurationMs + 1)
    })
    expect(document.querySelector('[role="dialog"][aria-label="Pair"]')).not.toBeInTheDocument()
  })
})
