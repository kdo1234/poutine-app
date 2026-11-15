import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NoteEditorChrome } from './NoteEditorChrome'

function rect(left: number, width: number): DOMRect {
  return { left, right: left + width, width, top: 0, bottom: 800, height: 800, x: left, y: 0, toJSON: () => ({}) } as DOMRect
}

const panels: HTMLElement[] = []
afterEach(() => {
  cleanup()
  for (const panel of panels.splice(0)) panel.remove()
  vi.restoreAllMocks()
})

describe('NoteEditorChrome placement', () => {
  it('centres the bottom bar on the note panel once the panel has slid in, not where it was mid-slide', async () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(440)
    const panel = document.createElement('div')
    panel.className = 'workspace-tab-panel'
    const editorRoot = document.createElement('div')
    editorRoot.className = 'markdown-body-editor'
    panel.append(editorRoot)
    document.body.append(panel)
    panels.push(panel)
    // Mid-slide: the iPhone panel enters 110 pt to the right, a transform no resize reports.
    const panelRect = vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(rect(110, 440))

    render(<NoteEditorChrome editorRoot={editorRoot} sourceMode={false} renderItem={(id) => <button type="button" aria-label={id} />} />)
    const bar = await screen.findByRole('toolbar', { name: 'Note actions' })
    // Only the part of the panel on screen counts: 110…440.
    expect(bar.style.left).toBe('275px')

    panelRect.mockReturnValue(rect(0, 440))
    act(() => { fireEvent.animationEnd(panel) })
    expect(bar.style.left).toBe('220px')
  })
})
