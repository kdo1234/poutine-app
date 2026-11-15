import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PanelScopedPopup } from './PanelScopedPopup'

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
})

function panels() {
  const panel = document.createElement('section')
  const inPanel = document.createElement('button')
  inPanel.textContent = 'In this panel'
  panel.append(inPanel)
  const other = document.createElement('button')
  other.textContent = 'In another panel'
  document.body.append(panel, other)
  return { panel, inPanel, other }
}

describe('PanelScopedPopup', () => {
  it('blocks only its panel, and Escape closes it only from inside that panel', async () => {
    const { panel, inPanel, other } = panels()
    inPanel.focus()
    const onClose = vi.fn()
    const view = render(<PanelScopedPopup scope={panel} title="Claude Code wants to create a task" onClose={onClose}><p>Body</p></PanelScopedPopup>)
    const dialog = screen.getByRole('dialog', { name: 'Claude Code wants to create a task' })
    expect(panel.contains(dialog)).toBe(true)
    expect(inPanel.inert).toBe(true)
    expect(other.inert).toBe(false)
    // The panel had focus, so the dialog took it.
    expect(panel.contains(document.activeElement)).toBe(true)
    // Escape typed in another panel is not this dialog's.
    other.focus()
    fireEvent.keyDown(other, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    const close = screen.getByRole('button', { name: 'Close' })
    close.focus()
    fireEvent.keyDown(close, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    await act(async () => { view.unmount() })
    expect(inPanel.inert).toBe(false)
  })

  it('does not take focus from another panel when it opens', () => {
    const { panel, other } = panels()
    other.focus()
    render(<PanelScopedPopup scope={panel} title="Waiting" onClose={vi.fn()}><p>Body</p></PanelScopedPopup>)
    expect(other).toHaveFocus()
  })
})
