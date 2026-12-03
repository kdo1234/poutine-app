import { fireEvent, render, screen } from '@testing-library/react'
import { createRef, useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { QuickAddPopupLayer, type QuickAddInput } from './QuickAddPopupLayer'

describe('QuickAddPopupLayer', () => {
  it('draws the rows in the phone tray, a labelled dialog, when asked for a tray', () => {
    const anchorRef = createRef<QuickAddInput>()
    render(<QuickAddPopupLayer tray label="Pick a person" anchorRef={anchorRef} onDismiss={vi.fn()}><button type="button">Riley</button></QuickAddPopupLayer>)
    expect(screen.getByRole('dialog', { name: 'Pick a person' }).className).toContain('quick-add-tray')
    expect(screen.getByRole('button', { name: 'Riley' })).toBeTruthy()
  })

  it('chooses the pressed row and keeps the click that ends the press off what the closed tray uncovers', () => {
    const anchorRef = createRef<QuickAddInput>()
    const chosen = vi.fn()
    const behind = vi.fn()
    function Host() {
      const [open, setOpen] = useState(true)
      return (
        <>
          <button type="button" onClick={behind}>Task row</button>
          {open ? (
            <QuickAddPopupLayer tray label="Projects" anchorRef={anchorRef} onDismiss={vi.fn()}>
              <div role="option" aria-selected={false} tabIndex={-1} onClick={() => { chosen(); setOpen(false) }}>Community garden</div>
            </QuickAddPopupLayer>
          ) : null}
        </>
      )
    }
    render(<Host />)
    const row = screen.getByRole('button', { name: 'Task row' })

    fireEvent.pointerDown(screen.getByRole('option', { name: 'Community garden' }))
    expect(chosen).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: 'Projects' })).toBeNull()
    fireEvent.click(row, { detail: 1 })
    expect(behind).not.toHaveBeenCalled()

    fireEvent.click(row, { detail: 1 })
    expect(behind).toHaveBeenCalledTimes(1)
  })

  it('lets a keyboard click, and the next press when no click came, through', () => {
    const anchorRef = createRef<QuickAddInput>()
    const behind = vi.fn()
    render(
      <>
        <button type="button" onClick={behind}>Task row</button>
        <QuickAddPopupLayer tray label="Projects" anchorRef={anchorRef} onDismiss={vi.fn()}>
          <div role="option" aria-selected={false} tabIndex={-1}>Community garden</div>
        </QuickAddPopupLayer>
      </>,
    )
    const row = screen.getByRole('button', { name: 'Task row' })
    fireEvent.pointerDown(screen.getByRole('option', { name: 'Community garden' }))
    fireEvent.click(row, { detail: 0 })
    expect(behind).toHaveBeenCalledTimes(1)

    fireEvent.pointerDown(screen.getByRole('option', { name: 'Community garden' }))
    fireEvent.pointerDown(row)
    fireEvent.click(row, { detail: 1 })
    expect(behind).toHaveBeenCalledTimes(2)
  })
})
