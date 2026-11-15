import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  macNoteExportActions,
  macNoteExportApi,
  notePrintElement,
  runMacNoteExport,
} from './noteExport'

afterEach(() => {
  document.body.replaceChildren()
  document.documentElement.removeAttribute('data-note-printing')
})

function noteDom() {
  const root = document.createElement('div')
  root.className = 'markdown-body-editor'
  root.innerHTML = '<div class="mdxeditor-toolbar"></div><div class="markdown-body-content"><p>Hi</p></div><div class="cm-content">source</div>'
  document.body.append(root)
  return root
}

describe('mac note export menu (NF13)', () => {
  it('lists Share, then Print, Save as PDF and Export as Markdown', () => {
    expect(macNoteExportActions.map((action) => action.label)).toEqual([
      'Share',
      'Print',
      'Save as PDF',
      'Export as Markdown',
    ])
  })

  it('is available only when the desktop bridge is installed', () => {
    const previous = window.poutine
    window.poutine = undefined as unknown as typeof window.poutine
    expect(macNoteExportApi()).toBeNull()
    const exportNote = vi.fn(async () => ({ ok: true as const }))
    window.poutine = { exportNote } as unknown as typeof window.poutine
    expect(macNoteExportApi()?.exportNote).toBe(exportNote)
    window.poutine = previous
  })

  it('marks the rendered note, not the toolbar, until the export returns', async () => {
    const root = noteDom()
    const rendered = notePrintElement(root)
    expect(rendered?.classList.contains('markdown-body-content')).toBe(true)
    expect(rendered?.classList.contains('mdxeditor-toolbar')).toBe(false)
    const exportNote = vi.fn(async () => {
      expect(rendered?.getAttribute('data-note-printing')).toBe('note')
      expect(document.documentElement.getAttribute('data-note-printing')).toBe('')
      expect(root.querySelector('.mdxeditor-toolbar')?.hasAttribute('data-note-printing')).toBe(false)
      return { ok: true as const }
    })
    const onFailed = vi.fn()
    await runMacNoteExport({
      action: 'pdf',
      text: 'Hi',
      fileName: 'Note',
      exportNote,
      renderedNote: rendered,
      onFailed,
    })
    expect(exportNote).toHaveBeenCalledWith({ action: 'pdf', text: 'Hi', fileName: 'Note' })
    expect(rendered?.hasAttribute('data-note-printing')).toBe(false)
    expect(document.documentElement.hasAttribute('data-note-printing')).toBe(false)
    expect(onFailed).not.toHaveBeenCalled()
  })

  it('does not report a cancelled export', async () => {
    const onFailed = vi.fn()
    await runMacNoteExport({
      action: 'markdown',
      text: 'Hi',
      fileName: 'Note',
      exportNote: async () => ({ ok: false, reason: 'cancelled' }),
      renderedNote: null,
      onFailed,
    })
    expect(onFailed).not.toHaveBeenCalled()
  })

  it('does not ask main to print when the rendered note is missing', async () => {
    const exportNote = vi.fn()
    const onFailed = vi.fn()
    await runMacNoteExport({
      action: 'print',
      text: 'Hi',
      fileName: 'Note',
      exportNote,
      renderedNote: null,
      onFailed,
    })
    expect(exportNote).not.toHaveBeenCalled()
    expect(onFailed).toHaveBeenCalledOnce()
  })

  it('uses the plain text when the rich body is not mounted', () => {
    const root = document.createElement('div')
    root.innerHTML = '<textarea class="markdown-editor-fallback"></textarea>'
    expect(notePrintElement(root)?.tagName).toBe('TEXTAREA')
  })
})
