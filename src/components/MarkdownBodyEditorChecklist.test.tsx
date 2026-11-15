import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react'
import { $getRoot, $getSelection, $isRangeSelection, UNDO_COMMAND, type LexicalEditor } from 'lexical'
import type { DeviceClass } from '../app/deviceClass'
import { describe, expect, it, vi } from 'vitest'
import { useAppNotices } from '../app/appNoticeStore'
import { placeCaretAtEnd, renderMarkdownEditor as renderEditor, typeText } from '../test/markdownEditorHarness'
import { at } from '../test/at';
async function selectAllText(editor: LexicalEditor) {
  await act(async () => {
    editor.update(() => {
      const texts = $getRoot().getAllTextNodes()
      const first = texts[0]
      const last = texts[texts.length - 1]
      if (!first || !last) return
      const selection = first.select(0, 0)
      selection.focus.set(last.getKey(), last.getTextContentSize(), 'text')
    }, { discrete: true })
  })
}

/** Waits past the editor's 300 ms commit debounce, then returns the last emitted body. */
async function lastEmittedMarkdown(onChange: ReturnType<typeof vi.fn>) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400))
  })
  await waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 2000 })
  return String(at(onChange.mock.calls, onChange.mock.calls.length - 1)[0])
}

describe('rich editor markdown output', () => {
  it('does not escape plain square brackets in prose', async () => {
    const { editor, onChange } = await renderEditor('I owe [bank] money')
    await placeCaretAtEnd(editor)
    await typeText(editor, '!')
    const markdown = await lastEmittedMarkdown(onChange)
    expect(markdown.trim()).toBe('I owe [bank] money!')
  })

  it('keeps brackets escaped where they would change meaning', async () => {
    const { editor, onChange } = await renderEditor('Literal \\[a](b) and \\[ ] box')
    await placeCaretAtEnd(editor)
    await typeText(editor, '!')
    const markdown = await lastEmittedMarkdown(onChange)
    // Either bracket or paren stays escaped so `[a](b)` never turns into a link.
    expect(markdown).not.toMatch(/(^|[^\\])\[a\]\(b\)/u)
    expect(markdown).toContain('\\[ ] box!')
  })

  it('edits any fenced code block as plain text and shows raw HTML read-only as written (R4d)', async () => {
    const { container, savedMarkdown } = await renderEditor('```js\nconst a = 1\n```\n\n<details>\n<summary>More</summary>\n\n</details>\n\nEnd')
    expect(container.querySelector('.markdown-code-block-language')?.textContent).toBe('js')
    expect(container.querySelector('.markdown-verbatim-block')?.textContent).toBe('<details>\n<summary>More</summary>')
    fireEvent.change(screen.getByLabelText('js code'), { target: { value: 'const a = 2' } })
    await waitFor(() => expect(savedMarkdown()).toBe('```js\nconst a = 2\n```\n\n<details>\n<summary>More</summary>\n\n</details>\n\nEnd'))
  })

  it('shows math read-only as written but keeps prices editable prose (R4d)', async () => {
    const { container } = await renderEditor('Energy $E = mc^2$ costs $5 and $6 today')
    expect(Array.from(container.querySelectorAll('.markdown-verbatim-inline'), (node) => node.textContent)).toEqual(['$E = mc^2$'])
    expect(container.querySelector('[contenteditable="true"]')?.textContent).toContain('costs $5 and $6 today')
  })
})

describe('rich editor keeps the note\'s markdown style', () => {
  it('keeps "-" bullets and "-" checklists when the note uses them', async () => {
    const { editor, onChange } = await renderEditor('- one\n- two\n\ntext\n\n- [ ] three')
    await placeCaretAtEnd(editor)
    await typeText(editor, '!')
    const markdown = await lastEmittedMarkdown(onChange)
    expect(markdown.trim()).toBe('- one\n- two\n\ntext\n\n- [ ] three!')
  })

  it('keeps "*" bullets, "_" emphasis and "__" strong when the note uses them', async () => {
    const { editor, onChange } = await renderEditor('* one\n* two\n\n_soft_ and __loud__ end')
    await placeCaretAtEnd(editor)
    await typeText(editor, '!')
    const markdown = await lastEmittedMarkdown(onChange)
    expect(markdown.trim()).toBe('* one\n* two\n\n_soft_ and __loud__ end!')
  })
})

describe('rich editor checklist input rule', () => {
  it('turns "- [ ] " typed at the start of a line into a real checklist item', async () => {
    const { editor, onChange, container } = await renderEditor('')
    await placeCaretAtEnd(editor)
    await typeText(editor, '- [ ] Pick up parcel')
    const markdown = await lastEmittedMarkdown(onChange)
    expect(markdown.trim()).toMatch(/^[-*] \[ \] Pick up parcel$/u)
    expect(container.querySelectorAll('li[role="checkbox"]')).toHaveLength(1)
  })

  it('supports "[x] " as a checked item and leaves earlier bullets as bullets', async () => {
    const { editor, onChange } = await renderEditor('- plain bullet')
    await placeCaretAtEnd(editor)
    await act(async () => {
      editor.update(() => {
        const selection = $getSelection()
        if ($isRangeSelection(selection)) selection.insertParagraph()
      }, { discrete: true })
    })
    await typeText(editor, '[x] Done already')
    const markdown = await lastEmittedMarkdown(onChange)
    const lines = markdown.trim().split('\n').filter(Boolean)
    expect(lines[0]).toMatch(/^[-*] plain bullet$/u)
    expect(lines[lines.length - 1]).toMatch(/^[-*] \[x\] Done already$/u)
  })
})

describe('checklist toolbar button', () => {
  it.each<DeviceClass>(['mac', 'iphone'])('is in the %s toolbar\'s List menu and turns the selected line into a real checklist', async (deviceClass) => {
    const { editor, onChange, container } = await renderEditor('Pick up parcel', { deviceClass })
    await selectAllText(editor)
    // The iPhone's List is on the keyboard pill (a lazy chunk, shown while the editor has focus).
    act(() => editor.getRootElement()?.focus())
    fireEvent.click(await screen.findByRole('button', { name: 'List' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Checklist' }))
    const markdown = await lastEmittedMarkdown(onChange)
    expect(markdown.trim()).toMatch(/^[-*] \[ \] Pick up parcel$/u)
    expect(container.querySelectorAll('li[role="checkbox"]')).toHaveLength(1)
  })

  it('inserts a real checklist item when nothing is selected', async () => {
    const { editor, onChange, container } = await renderEditor('')
    await placeCaretAtEnd(editor)
    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Checklist' }))
    const markdown = await lastEmittedMarkdown(onChange)
    expect(markdown).not.toContain('\\[')
    expect(container.querySelectorAll('li[role="checkbox"]')).toHaveLength(1)
  })
})

describe('Promote to task from the toolbar (touch / keyboard path)', () => {
  it.each<DeviceClass>(['mac', 'iphone'])('promotes the checklist item under the caret on %s and applies the returned link', async (deviceClass) => {
    const onPromoteCheckbox = vi.fn(async () => (markdown: string) => markdown.replace('Buy milk!', '[Buy milk!](poutine://object/task_1)'))
    const { editor, onChange } = await renderEditor('- [ ] Walk dog\n- [ ] Buy milk', { deviceClass, props: { onPromoteCheckbox } })
    await placeCaretAtEnd(editor)
    await typeText(editor, '!')
    // Click within the 300 ms commit debounce: the typed "!" must be flushed first.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Promote to task' }))
    })

    expect(onPromoteCheckbox).toHaveBeenCalledTimes(1)
    expect(onPromoteCheckbox).toHaveBeenCalledWith({ checkboxIndex: 1, markdown: expect.stringContaining('Buy milk!') })
    const markdown = await lastEmittedMarkdown(onChange)
    expect(markdown).toContain('[ ] [Buy milk!](poutine://object/task_1)')
  })

  it('is not offered when the editor has no promote handler', async () => {
    await renderEditor('- [ ] Walk dog')
    expect(screen.queryByRole('button', { name: 'Promote to task' })).not.toBeInTheDocument()
  })
})

describe('hovering an inserted photo', () => {
  // A photo is a thumbnail linked to its full file. The link popover caught the hover and
  // showed the editor's rewritten href (https://x.jpg); the picture gets its image actions.
  it('shows the image actions, not the link popover', async () => {
    const { container } = await renderEditor('Before\n\n[![Image](abc_thumb.jpg)](abc.jpg)\n\nAfter')
    const decorator = await waitFor(() => {
      const found = container.querySelector('a[href] [data-lexical-decorator]')
      if (!found) throw new Error('no linked image yet')
      return found
    })
    // jsdom does not render MDXEditor's image component; put in the markup the app renders.
    decorator.innerHTML = '<div data-editor-block-type="image"><div><img alt="Image" src="blob:app://poutine/abc"></div></div>'
    fireEvent.mouseOver(decorator.querySelector('img')!)
    await waitFor(() => expect(document.querySelector('.markdown-image-actions')).toBeInTheDocument())
    expect(document.querySelector('.markdown-link-action-popover')).not.toBeInTheDocument()
  })
})

describe('Promote to task from the checklist item hover button', () => {
  const hoverLayer = () => document.querySelector<HTMLElement>('.markdown-checkbox-actions')

  // The layer is portaled, but React bubbled its mouseover to the editor, which found no item
  // under the pointer and closed it: the icon flickered and the button could not be clicked.
  it('stays open while the pointer is on its button, so the button can be clicked', async () => {
    const onPromoteCheckbox = vi.fn(async () => (markdown: string) => markdown)
    const { container } = await renderEditor('- [ ] Walk dog\n- [ ] Marigolds', { props: { onPromoteCheckbox } })
    const item = container.querySelectorAll('li[role="checkbox"]')[1]!
    fireEvent.mouseOver(item)
    await waitFor(() => expect(hoverLayer()).toBeInTheDocument())
    const layer = hoverLayer()!
    const button = layer.querySelector('button')!
    // A real pointer: each mouseover names the element it came from, so React's mouseenter
    // fires only for the element entered (the icon), not again for the layer.
    const icon = button.querySelector('svg')!
    fireEvent.mouseOver(layer, { relatedTarget: item })
    fireEvent.mouseOver(button, { relatedTarget: layer })
    fireEvent.mouseOver(icon, { relatedTarget: button })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
    })
    expect(hoverLayer()).toBe(layer)
    fireEvent.click(button)
    expect(onPromoteCheckbox).toHaveBeenCalledWith({ checkboxIndex: 1, markdown: expect.stringContaining('Marigolds') })
  })

  it('sits left of the item, on its first line, and closes a moment after the pointer leaves the item', async () => {
    const onPromoteCheckbox = vi.fn(async () => (markdown: string) => markdown)
    const { container } = await renderEditor('- [ ] Marigolds\n\nAfter', { props: { onPromoteCheckbox } })
    const item = container.querySelector<HTMLElement>('li[role="checkbox"]')!
    item.getBoundingClientRect = () => DOMRect.fromRect({ x: 200, y: 100, width: 300, height: 24 })
    fireEvent.mouseOver(item)
    await waitFor(() => expect(hoverLayer()).toBeInTheDocument())
    expect(hoverLayer()).toHaveAttribute('data-placement', 'left-start')
    fireEvent.mouseOver(container.querySelector('p')!)
    expect(hoverLayer()).toBeInTheDocument()
    await waitFor(() => expect(hoverLayer()).not.toBeInTheDocument())
  })
})

describe('Promote to task from the checklist item context menu', () => {
  it('right-clicking a checklist item offers Promote to task, targeting that item even when the caret is elsewhere', async () => {
    const onPromoteCheckbox = vi.fn(async () => (markdown: string) => markdown.replace('Buy milk', '[Buy milk](poutine://object/task_1)'))
    const { editor, container, onChange } = await renderEditor('- [ ] Walk dog\n- [ ] Buy milk', { props: { onPromoteCheckbox } })
    await placeCaretAtEnd(editor) // caret sits on the second item; right-click the first anyway.

    const items = container.querySelectorAll('li[role="checkbox"]')
    expect(items).toHaveLength(2)
    fireEvent.contextMenu(items[0]!, { clientX: 120, clientY: 80 })

    const menuItem = await screen.findByRole('menuitem', { name: 'Promote to task' })
    fireEvent.click(menuItem)

    expect(onPromoteCheckbox).toHaveBeenCalledTimes(1)
    expect(onPromoteCheckbox).toHaveBeenCalledWith({ checkboxIndex: 0, markdown: expect.stringContaining('Walk dog') })
    const markdown = await lastEmittedMarkdown(onChange)
    expect(markdown).toContain('[ ] [Buy milk](poutine://object/task_1)')
  })

  it('is not offered for a checkbox already linked to a task (recovering the real href past Lexical\'s about:blank link sanitization)', async () => {
    const onPromoteCheckbox = vi.fn(async () => (markdown: string) => markdown.replace('Buy milk', '[Buy milk](poutine://object/task_1)'))
    const { editor, container, onChange } = await renderEditor('- [ ] Buy milk', { props: { onPromoteCheckbox } })
    await placeCaretAtEnd(editor)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Promote to task' }))
    })
    await lastEmittedMarkdown(onChange) // commits the link into lastMarkdownRef, which the already-linked check reads.
    onPromoteCheckbox.mockClear()

    // Rendered links get their href sanitized to "about:blank" (Lexical's
    // LinkNode.sanitizeUrl only allows http/https/mailto/sms/tel), so this
    // item's real target is only recoverable from the committed markdown —
    // asserting the guard actually works, not just that the href starts
    // with the right prefix (which would never be true for a live link).
    expect(container.querySelector('li[role="checkbox"] a')?.getAttribute('href')).toBe('about:blank')

    fireEvent.contextMenu(container.querySelector('li[role="checkbox"]')!, { clientX: 40, clientY: 40 })
    expect(screen.queryByRole('menuitem', { name: 'Promote to task' })).not.toBeInTheDocument()
    expect(onPromoteCheckbox).not.toHaveBeenCalled()
  })

  it('closes the menu without promoting when the editor is clicked elsewhere (the same dismiss path every other markdown popover uses)', async () => {
    const onPromoteCheckbox = vi.fn()
    const { container, root } = await renderEditor('- [ ] Walk dog', { props: { onPromoteCheckbox } })
    const item = container.querySelector('li[role="checkbox"]')!
    fireEvent.contextMenu(item, { clientX: 40, clientY: 40 })
    await screen.findByRole('menuitem', { name: 'Promote to task' })

    fireEvent.pointerDown(root)

    expect(screen.queryByRole('menuitem', { name: 'Promote to task' })).not.toBeInTheDocument()
    expect(onPromoteCheckbox).not.toHaveBeenCalled()
  })

  it('offers Promote with sub-items only when unlinked labeled children exist', async () => {
    const onPromoteCheckbox = vi.fn(async () => (markdown: string) => markdown)
    const { container } = await renderEditor('- [ ] Parent\n  - [ ] Child\n- [ ] Sibling', { props: { onPromoteCheckbox } })
    const items = container.querySelectorAll('li[role="checkbox"]')
    fireEvent.contextMenu(items[0]!, { clientX: 40, clientY: 40 })
    const withChildren = await screen.findByRole('menuitem', { name: 'Promote with sub-items' })
    fireEvent.click(withChildren)
    expect(onPromoteCheckbox).toHaveBeenCalledWith(expect.objectContaining({ checkboxIndex: 0, withSubItems: true }))
    onPromoteCheckbox.mockClear()
    fireEvent.contextMenu(items[2]!, { clientX: 40, clientY: 120 })
    await screen.findByRole('menuitem', { name: 'Promote to task' })
    expect(screen.queryByRole('menuitem', { name: 'Promote with sub-items' })).not.toBeInTheDocument()
  })

  it('is not offered when the editor has no promote handler, and the native menu is left alone', async () => {
    const { container } = await renderEditor('- [ ] Walk dog')
    const item = container.querySelector('li[role="checkbox"]')!
    const event = fireEvent.contextMenu(item, { clientX: 10, clientY: 10 })
    expect(screen.queryByRole('menuitem', { name: 'Promote to task' })).not.toBeInTheDocument()
    // event.preventDefault() was not called, so the browser's own context menu still runs.
    expect(event).toBe(true)
  })

  it('TIN9: Unlink keeps the checkbox text and drops the task link', async () => {
    const onPromoteCheckbox = vi.fn(async () => (markdown: string) => markdown.replace('Buy milk', '[Buy milk](poutine://object/task_1)'))
    const { editor, container, onChange } = await renderEditor('- [ ] Buy milk', { props: { onPromoteCheckbox } })
    await placeCaretAtEnd(editor)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Promote to task' }))
    })
    await lastEmittedMarkdown(onChange)

    fireEvent.contextMenu(container.querySelector('li[role="checkbox"]')!, { clientX: 40, clientY: 40 })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Unlink' }))

    const markdown = await lastEmittedMarkdown(onChange)
    expect(markdown).toContain('- [ ] Buy milk')
    expect(markdown).not.toContain('task_1')
    expect(screen.queryByRole('menuitem', { name: 'Promote to task' })).not.toBeInTheDocument()
  })

  it('TIN9: Undo after Promote drops the link and deletes the task', async () => {
    const onUndoPromotedTask = vi.fn()
    const onPromoteCheckbox = vi.fn(async () => (markdown: string) => markdown.replace('Buy milk', '[Buy milk](poutine://object/task_new)'))
    const { editor, onChange } = await renderEditor('- [ ] Buy milk', { props: { onPromoteCheckbox, onUndoPromotedTask } })
    await placeCaretAtEnd(editor)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Promote to task' }))
    })
    const linked = await lastEmittedMarkdown(onChange)
    expect(linked).toContain('task_new')

    await act(async () => {
      editor.dispatchCommand(UNDO_COMMAND, undefined)
    })
    await waitFor(() => expect(onUndoPromotedTask).toHaveBeenCalledWith('task_new'))
  })

  it('TIN9: deleting a linked line toasts that the task was kept', async () => {
    const onPromoteCheckbox = vi.fn(async () => (markdown: string) => markdown.replace('Buy milk', '[Buy milk](poutine://object/task_kept)'))
    const { editor, onChange } = await renderEditor('- [ ] Buy milk', { props: { onPromoteCheckbox } })
    await placeCaretAtEnd(editor)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Promote to task' }))
    })
    await lastEmittedMarkdown(onChange)
    onChange.mockClear()

    await act(async () => {
      editor.update(() => {
        $getRoot().clear()
      }, { discrete: true })
    })
    await lastEmittedMarkdown(onChange)

    const notices = renderHook(() => useAppNotices())
    expect(notices.result.current.some((notice) => notice.message === 'Task kept in Tasks · Delete task too · Undo')).toBe(true)
    notices.unmount()
  })
})

describe('a checklist item focused by a click', () => {
  it('drops the keyboard ring Lexical\'s focus would draw after typing, and keeps it for the keyboard', async () => {
    const { container } = await renderEditor('- [ ] Beans')
    const item = container.querySelector<HTMLElement>('li[role="checkbox"]')!
    // jsdom draws no ring: as Chromium does after typing, the focused item matches :focus-visible
    // unless it was focused with focusVisible: false.
    let ringOff = false
    const matches = item.matches.bind(item)
    vi.spyOn(item, 'matches').mockImplementation((selector: string) => (selector === ':focus-visible' ? document.activeElement === item && !ringOff : matches(selector)))
    const focus = vi.spyOn(item, 'focus')
    const realFocus = HTMLElement.prototype.focus
    focus.mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
      ringOff = options?.focusVisible === false
      realFocus.call(this, options)
    })

    fireEvent.pointerDown(item)
    item.focus()
    expect(focus).toHaveBeenLastCalledWith({ focusVisible: false, preventScroll: true })

    focus.mockClear()
    item.blur()
    fireEvent.keyDown(document.body, { key: 'ArrowDown' })
    item.focus()
    expect(focus).toHaveBeenCalledTimes(1)
  })
})
