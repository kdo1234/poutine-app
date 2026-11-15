import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { $createTextNode, $getRoot, type LexicalEditor } from 'lexical'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ObjectReferenceSearch } from '../app/objectLinkSearch'
import type { ResolvedObjectReference } from '../domain/objectReferences'
import { placeCaretAtEnd, renderMarkdownEditor, typeText } from '../test/markdownEditorHarness'
import { objectPickerWaitMs } from './objectPicker'
import { objectLinkTriggerQuery } from './markdownObjectLinkSearch'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'
import { at } from '../test/at';

// The picker debounce is a real clock that machine load can outrun. A test that needs the query
// still pending drops the debounce's timer (by its delay), so only Enter settles the query.
function holdPickerDebounceOpen() {
  const realSetTimeout = window.setTimeout.bind(window)
  return vi.spyOn(window, 'setTimeout').mockImplementation(((handler: TimerHandler, delay?: number, ...args: unknown[]) =>
    delay === objectPickerWaitMs ? 0 : realSetTimeout(handler, delay, ...args)) as typeof window.setTimeout)
}
afterEach(() => { vi.restoreAllMocks() })

// Drives the real MDXEditor/Lexical stack: the `[[` caret search reads the
// live DOM selection, so mocks would not exercise the code-context and IME rules.

const alice: ResolvedObjectReference = { kind: 'person', id: 'person_alice001', title: 'Alice Able', exists: true }
const bob: ResolvedObjectReference = { kind: 'person', id: 'person_bob00001', title: 'Bob Baker', exists: true }
const plan: ResolvedObjectReference = { kind: 'note', id: 'note_plan00001', title: 'Q3_plan *draft* 2+2=4', exists: true }

async function pickedMarkdown(onChange: { mock: { calls: unknown[][] } }) {
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Insert object link' })).not.toBeInTheDocument())
  await settle(400)
  const value = onChange.mock.calls.at(-1)?.[0]
  return typeof value === 'string' ? value : ''
}

function renderEditor(value: string, searchObjectReferences: ObjectReferenceSearch) {
  return renderMarkdownEditor(value, { props: { searchObjectReferences } })
}

/** Types characters one keystroke at a time at the end of the last text node, firing keyup like a real keyboard. */
async function typeAtEnd(editor: LexicalEditor, root: HTMLElement, text: string) {
  root.focus()
  await placeCaretAtEnd(editor)
  for (const character of text) {
    await typeText(editor, character)
    fireEvent.keyUp(root, { key: character })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

async function settle(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

describe('objectLinkTriggerQuery', () => {
  function textIn(html: string) {
    const root = document.createElement('div')
    root.innerHTML = html
    const node = root.querySelector('[data-target]')!.firstChild!
    return { root, node }
  }

  it('returns the query typed after [[ in plain text', () => {
    const { root, node } = textIn('<p><span data-target>see [[ali</span></p>')
    expect(objectLinkTriggerQuery(root, node, 'see [[ali'.length)).toBe('ali')
  })

  it('ignores [[ inside inline code, code blocks and CodeMirror', () => {
    for (const html of [
      '<p><code><span data-target>x [[ali</span></code></p>',
      '<pre><span data-target>x [[ali</span></pre>',
      '<div class="cm-editor"><div class="cm-line"><span data-target>x [[ali</span></div></div>',
    ]) {
      const { root, node } = textIn(html)
      expect(objectLinkTriggerQuery(root, node, 'x [[ali'.length)).toBeNull()
    }
  })

  it('ignores element anchors (offset is a child index, not a character offset)', () => {
    const root = document.createElement('div')
    root.innerHTML = '<p>[[ali</p>'
    expect(objectLinkTriggerQuery(root, root.firstChild!, 1)).toBeNull()
  })
})

describe('MarkdownBodyEditor [[ object link search', () => {
  it('queries the read-model search debounced, not once per keystroke', async () => {
    const search = vi.fn<ObjectReferenceSearch>(() => [alice])
    const { editor, root } = await renderEditor('Meet ', search)

    await typeAtEnd(editor, root, '[[alic')
    await settle(250)

    expect(await screen.findByRole('dialog', { name: 'Insert object link' })).toBeInTheDocument()
    expect(screen.getByText('Alice Able')).toBeInTheDocument()
    const queries = search.mock.calls.map((call) => call[0])
    expect(queries.at(-1)).toBe('alic')
    expect(queries).not.toContain('al')
    expect(queries).not.toContain('ali')
  })

  it('says the vault index is unavailable, not "No matches", when the read model cannot answer (READ-5)', async () => {
    const search = Object.assign(vi.fn<ObjectReferenceSearch>(() => []), { unavailable: () => true, loading: () => false })
    const { editor, root } = await renderEditor('Meet ', search)

    await typeAtEnd(editor, root, '[[alic')
    await settle(250)

    expect(await screen.findByRole('dialog', { name: 'Insert object link' })).toHaveTextContent(readModelUnavailableMessage)
    expect(screen.queryByText('No matches')).not.toBeInTheDocument()
  })

  it('shows that it is searching while the read model has not answered yet', async () => {
    const search = Object.assign(vi.fn<ObjectReferenceSearch>(() => []), { unavailable: () => false, loading: () => true })
    const { editor, root } = await renderEditor('Meet ', search)

    await typeAtEnd(editor, root, '[[alic')
    await settle(250)

    expect(await screen.findByRole('dialog', { name: 'Insert object link' })).toHaveTextContent('Searching…')
    expect(screen.queryByText('No matches')).not.toBeInTheDocument()
  })

  it('does not open inside inline code', async () => {
    const search = vi.fn<ObjectReferenceSearch>(() => [alice])
    const { editor, root } = await renderEditor('Meet', search)
    root.focus()
    await act(async () => {
      editor.update(() => {
        const existing = $getRoot().getAllTextNodes()[0]
        const code = $createTextNode('x [[al')
        code.toggleFormat('code')
        existing?.replace(code)
        code.select()
      }, { discrete: true })
    })
    expect(window.getSelection()?.anchorNode?.parentElement?.closest('code')).not.toBeNull()

    fireEvent.keyUp(root, { key: 'l' })
    await settle(250)

    expect(screen.queryByRole('dialog', { name: 'Insert object link' })).not.toBeInTheDocument()
    expect(search).not.toHaveBeenCalled()
  })

  it('ignores Enter while an IME composition is active, then picks the result on a real Enter', async () => {
    const search = vi.fn<ObjectReferenceSearch>(() => [alice])
    const { editor, root, onChange } = await renderEditor('Meet ', search)

    await typeAtEnd(editor, root, '[[al')
    await settle(250)
    expect(await screen.findByRole('dialog', { name: 'Insert object link' })).toBeInTheDocument()

    // A CJK IME commits its composition with Enter; that Enter must not pick a result.
    fireEvent.compositionStart(root, { data: '' })
    fireEvent.keyDown(root, { key: 'Enter', isComposing: true, keyCode: 229 })
    fireEvent.compositionEnd(root, { data: '' })
    await settle(0)
    expect(screen.getByRole('dialog', { name: 'Insert object link' })).toBeInTheDocument()

    fireEvent.keyDown(root, { key: 'Enter' })
    const markdown = await pickedMarkdown(onChange)
    expect(markdown).toContain('[Alice Able](poutine://object/person_alice001)')
    expect(markdown).not.toContain('[[al')
  })

  it('Enter before the debounce lands inserts the match for what is typed, not the earlier query\'s row (B7)', async () => {
    const search = vi.fn<ObjectReferenceSearch>((query) => (query.trim() ? [alice] : [bob]))
    holdPickerDebounceOpen()
    const { editor, root, onChange } = await renderEditor('Meet ', search)

    await typeAtEnd(editor, root, '[[alic')
    // The rows still answer the empty query typed with `[[`; Enter comes before the debounce.
    expect(screen.getByText('Bob Baker')).toBeInTheDocument()
    fireEvent.keyDown(root, { key: 'Enter' })

    const markdown = await pickedMarkdown(onChange)
    expect(markdown).toContain('[Alice Able](poutine://object/person_alice001)')
    expect(markdown).not.toContain('Bob Baker')
    expect(markdown).not.toContain('[[alic')
  })

  it('ArrowDown then Enter inserts the highlighted row, and the inserted title keeps only the link codec escapes (A2b)', async () => {
    const search = vi.fn<ObjectReferenceSearch>(() => [alice, plan])
    const { editor, root, onChange } = await renderEditor('See ', search)

    await typeAtEnd(editor, root, '[[q')
    await settle(250)
    fireEvent.keyDown(root, { key: 'ArrowDown' })
    fireEvent.keyDown(root, { key: 'Enter' })

    const markdown = await pickedMarkdown(onChange)
    // Only the link codec's escapes (B16) stay; mdast's `\=` is gone.
    expect(markdown).toContain('[Q3_plan \\*draft\\* 2+2=4](poutine://object/note_plan00001)')
  })

  it('names the list and its highlighted row on the editor, and Escape keeps the search closed until the query changes (B6)', async () => {
    const search = vi.fn<ObjectReferenceSearch>(() => [alice, plan])
    const { editor, root } = await renderEditor('See ', search)

    await typeAtEnd(editor, root, '[[q')
    await settle(250)
    const listbox = await screen.findByRole('listbox')
    expect(root).toHaveAttribute('aria-controls', listbox.id)
    fireEvent.keyDown(root, { key: 'ArrowDown' })
    const second = at(within(listbox).getAllByRole('option'), 1)
    expect(root).toHaveAttribute('aria-activedescendant', second.id)

    fireEvent.keyDown(root, { key: 'Escape' })
    fireEvent.keyUp(root, { key: 'Escape' })
    await settle(50)
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(root).not.toHaveAttribute('aria-activedescendant')
    expect(root).not.toHaveAttribute('aria-controls')

    await typeAtEnd(editor, root, 'u')
    await settle(250)
    expect(await screen.findByRole('listbox')).toBeInTheDocument()
  })
})
