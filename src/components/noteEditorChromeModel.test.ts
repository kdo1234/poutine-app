// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { markdownMenuCommandIds, noteToolbarCommandIds, noteToolbarLayout, touchOnlyMarkdownCommandIds } from './MarkdownBodyEditorModel'
import { noteChromeGroups, noteKeyboardToolbarBottom } from './noteEditorChromeModel'
import { noteEditorToolbarFor } from '../app/noteEditorToolbar'

describe('the note toolbar on each platform', () => {
  it('gives the Mac and the iPad the same top toolbar', () => {
    for (const platform of ['mac', 'ipad'] as const) expect(noteEditorToolbarFor('bar', platform, 1024)).toBe('bar')
    expect(noteToolbarLayout.bar).toEqual([['format-menu', 'heading', 'list-menu', 'insert-menu'], ['undo', 'redo'], ['promote-task']])
    expect(noteToolbarLayout['bar-pinned']).toEqual([['dictation', 'copy', 'source-toggle', 'contents']])
  })

  it('puts an iPad window narrower than an iPhone on the pill, and never the Mac', () => {
    expect(noteEditorToolbarFor('bar', 'ipad', 375)).toBe('pill')
    expect(noteEditorToolbarFor('bar', 'mac', 375)).toBe('bar')
    expect(noteEditorToolbarFor('pill', 'iphone', 1024)).toBe('pill')
  })

  it('gives the iPhone pill the Mac grouping: the same four menus, then Undo, Promote in a checklist item, then dictation', () => {
    expect(noteChromeGroups('pill', false)).toEqual([['format-menu', 'heading', 'list-menu', 'insert-menu'], ['undo'], ['dictation', 'dismiss-keyboard']])
    expect(noteChromeGroups('pill', true)).toEqual([['format-menu', 'heading', 'list-menu', 'insert-menu'], ['undo', 'promote-task'], ['dictation', 'dismiss-keyboard']])
    expect(noteChromeGroups('pill-table', true)).toEqual([['table-add-row', 'table-add-column', 'table-remove-row', 'table-remove-column'], ['dismiss-keyboard']])
    expect(noteChromeGroups('pill-source', false)).toEqual([['source-toggle'], ['dismiss-keyboard']])
  })

  it('gives the iPhone bottom bar the single Source toggle and Contents, then Promote after Checklist in a checklist item', () => {
    expect(noteChromeGroups('bottom', false)).toEqual([['source-toggle', 'contents'], ['check-list', 'attach', 'capture', 'new-note']])
    expect(noteChromeGroups('bottom', true)).toEqual([['source-toggle', 'contents'], ['check-list', 'promote-task', 'attach', 'capture', 'new-note']])
  })

  it('opens the same menus everywhere, with the touch-only commands left to touch', () => {
    expect(markdownMenuCommandIds).toEqual({
      'format-menu': ['bold', 'italic', 'strikethrough', 'quote', 'code'],
      heading: ['style-body', 'style-h1', 'style-h2', 'style-h3', 'style-h4', 'style-code-block'],
      'list-menu': ['numbered-list', 'bullet-list', 'check-list', 'indent', 'outdent'],
      'insert-menu': ['link', 'image', 'attach', 'object-link', 'insert-view', 'table', 'divider'],
    })
    expect([...touchOnlyMarkdownCommandIds]).toEqual(['attach', 'dismiss-keyboard', 'capture', 'new-note'])
    // The Mac's toolbar never shows a touch-only command.
    expect([...noteToolbarCommandIds('bar'), ...noteToolbarCommandIds('bar-pinned')].filter((id) => touchOnlyMarkdownCommandIds.has(id))).toEqual([])
  })
})

describe('noteKeyboardToolbarBottom', () => {
  it('sits on the keyboard reported by the native plugin', () => {
    expect(noteKeyboardToolbarBottom({ layoutHeight: 956, keyboardHeight: 336 })).toBe(336)
  })

  it('follows the visual viewport when it reports a taller keyboard or the page is scrolled', () => {
    expect(noteKeyboardToolbarBottom({ layoutHeight: 956, keyboardHeight: 0, viewport: { height: 620, offsetTop: 0 } })).toBe(336)
    expect(noteKeyboardToolbarBottom({ layoutHeight: 956, keyboardHeight: 300, viewport: { height: 600, offsetTop: 20 } })).toBe(336)
  })

  it('rests on the bottom edge when no keyboard is shown', () => {
    expect(noteKeyboardToolbarBottom({ layoutHeight: 956, keyboardHeight: 0, viewport: { height: 956, offsetTop: 0 } })).toBe(0)
    expect(noteKeyboardToolbarBottom({ layoutHeight: 956, keyboardHeight: -4 })).toBe(0)
  })
})
