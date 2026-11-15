import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const editable = vi.hoisted(() => ({ value: true }))
vi.mock(import('@mdxeditor/editor'), async (importOriginal) => {
  const actual = await importOriginal()
  // The panel reads only setCode and parentEditor.isEditable from the code block context.
  const context = () => ({ setCode: vi.fn(), parentEditor: { isEditable: () => editable.value } }) as unknown as ReturnType<typeof actual.useCodeBlockEditorContext>
  return { ...actual, useCodeBlockEditorContext: context }
})

const { PlainTextCodeBlockEditor } = await import('./PlainTextCodeBlockEditor')

const props = (code: string, language: string) => ({ code, language, meta: '', nodeKey: 'k', focusEmitter: { subscribe: vi.fn() } }) as unknown as Parameters<typeof PlainTextCodeBlockEditor>[0]

describe('PlainTextCodeBlockEditor', () => {
  it('shows the language, sizes the field to the code and is read-only when the editor is', () => {
    editable.value = false
    render(<PlainTextCodeBlockEditor {...props('a\nb\nc', 'sh')} />)
    const field = screen.getByLabelText<HTMLTextAreaElement>('sh code')
    expect(field.getAttribute('rows')).toBe('3')
    expect(field.readOnly).toBe(true)
    expect(screen.getByText('sh')).toBeTruthy()
  })

  it('labels a block without a language "Plain text"', () => {
    editable.value = true
    render(<PlainTextCodeBlockEditor {...props('x', '')} />)
    expect(screen.getByLabelText<HTMLTextAreaElement>('Plain text code').readOnly).toBe(false)
  })
})
