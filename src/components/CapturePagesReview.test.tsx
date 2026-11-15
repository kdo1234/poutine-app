import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CapturedPage } from '../domain/ocrTypes'
import { CapturePagesReview } from './CapturePagesReview'

const page = (n: number): CapturedPage => ({ bytes: new Uint8Array([n]), width: 10, height: 10, mimeType: 'image/jpeg' })

function setup(count = 2) {
  const handlers = { onAddPage: vi.fn(), onRetake: vi.fn(), onRemove: vi.fn(), onDone: vi.fn(), onCancel: vi.fn() }
  render(<CapturePagesReview pages={Array.from({ length: count }, (_, i) => page(i))} {...handlers} />)
  return handlers
}

describe('CapturePagesReview', () => {
  beforeEach(() => {
    let n = 0
    URL.createObjectURL = vi.fn(() => `blob:page-${n++}`)
    URL.revokeObjectURL = vi.fn()
  })
  afterEach(cleanup)

  it('shows the page just taken and a thumbnail per page', () => {
    setup(3)
    expect(screen.getByRole('img', { name: 'Page 3 just taken' })).toBeTruthy()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByRole('list', { name: '3 pages taken' })).toBeTruthy()
  })

  it('Add page is the default, and every button works by click', async () => {
    const h = setup()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add page' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add page' }))
    await userEvent.click(screen.getByRole('button', { name: 'Retake' }))
    await userEvent.click(screen.getByRole('button', { name: 'Done' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await userEvent.click(screen.getByRole('button', { name: 'Remove page 2' }))
    expect([h.onAddPage, h.onRetake, h.onDone, h.onCancel].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 1, 1])
    expect(h.onRemove).toHaveBeenCalledWith(1)
  })

  it('Space adds a page once, Enter is Done and Escape cancels, with the default button focused', async () => {
    const h = setup()
    await userEvent.keyboard(' ')
    expect(h.onAddPage).toHaveBeenCalledTimes(1)
    await userEvent.keyboard('{Enter}')
    expect(h.onDone).toHaveBeenCalledTimes(1)
    expect(h.onAddPage).toHaveBeenCalledTimes(1)
    await userEvent.keyboard('{Escape}')
    expect(h.onCancel).toHaveBeenCalledTimes(1)
  })

  it('Space with nothing focused adds a page', () => {
    const h = setup()
    ;(document.activeElement as HTMLElement).blur()
    fireEvent.keyDown(document.body, { key: ' ' })
    expect(h.onAddPage).toHaveBeenCalledTimes(1)
  })

  it('Enter on Retake retakes (the button keeps its own key), and Done is off with no pages', async () => {
    const h = setup()
    screen.getByRole('button', { name: 'Retake' }).focus()
    await userEvent.keyboard('{Enter}')
    expect(h.onRetake).toHaveBeenCalledTimes(1)
    expect(h.onDone).not.toHaveBeenCalled()
    cleanup()
    setup(0)
    expect((screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('revokes the thumbnail URLs when the pages go away', () => {
    setup()
    cleanup()
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
  })
})
