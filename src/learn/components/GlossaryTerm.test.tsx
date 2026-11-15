import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { GlossaryEntry } from '../domain/packTypes.ts'
import { GlossaryTerm } from './GlossaryTerm'
import { GlossaryContext } from './glossaryContext'

const entry = { term: 'index', line: 'A lookup table.', owner: 'concept-1' } as unknown as GlossaryEntry

function renderTerm() {
  return render(
    <GlossaryContext.Provider value={{ entries: new Map([['index', entry]]), titleFor: () => undefined }}>
      <GlossaryTerm term="index">index</GlossaryTerm>
    </GlossaryContext.Provider>,
  )
}

function pressEscape(target: EventTarget) {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  act(() => { target.dispatchEvent(event) })
  return event
}

describe('GlossaryTerm dismissal', () => {
  it('closes a pinned definition on Escape through the modal owner, which prevents and stops the key', () => {
    const view = renderTerm()
    const button = view.getByRole('button', { name: 'index: glossary' })
    fireEvent.click(button)
    expect(screen.getByText('A lookup table.')).toBeInTheDocument()
    const leaked = vi.fn()
    window.addEventListener('keydown', leaked)
    const event = pressEscape(button)
    window.removeEventListener('keydown', leaked)
    expect(event.defaultPrevented).toBe(true)
    expect(leaked).not.toHaveBeenCalled()
    expect(screen.queryByText('A lookup table.')).not.toBeInTheDocument()
  })

  it('also closes a hover-opened definition, and a second Escape is left to the page', () => {
    const view = renderTerm()
    const button = view.getByRole('button', { name: 'index: glossary' })
    fireEvent.focus(button)
    expect(screen.getByText('A lookup table.')).toBeInTheDocument()
    pressEscape(button)
    expect(screen.queryByText('A lookup table.')).not.toBeInTheDocument()
    expect(pressEscape(button).defaultPrevented).toBe(false)
  })
})
