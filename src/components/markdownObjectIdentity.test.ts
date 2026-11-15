// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import type { LinkedTaskLineView } from '../domain/noteTaskRow'
import { objectHrefForAnchor, paintLinkedTaskRows, paintNoteBacklinkLine, taskRowToggleTarget } from './markdownObjectIdentity'
import { at } from '../test/at';

const markdown = '- [ ] [Cached](poutine://object/task_abc123xy)\n- [ ] [Other](poutine://object/task_def45678)'

function line(patch: Partial<LinkedTaskLineView> & Pick<LinkedTaskLineView, 'taskId' | 'name'>): LinkedTaskLineView {
  return { status: 'open', missing: false, dueLabel: '', assigneeLabel: '', ...patch }
}

function mount() {
  document.body.innerHTML = `
    <div class="mdxeditor-root-contenteditable">
      <ul>
        <li role="checkbox"><a href="about:blank">Cached</a></li>
        <li role="checkbox">Plain</li>
        <li role="checkbox"><a href="about:blank">Other</a></li>
      </ul>
    </div>`
  return document.body
}

describe('object links by identity', () => {
  it('uses the stamped id, and otherwise the link at the same position, never the text', () => {
    document.body.innerHTML = `
      <div class="mdxeditor-root-contenteditable">
        <a href="about:blank">Cached</a>
        <a href="about:blank">Cached</a>
      </div>`
    const root = document.querySelector('.mdxeditor-root-contenteditable')!
    const anchors = Array.from(root.querySelectorAll('a'))
    at(anchors, 0).dataset.objectId = 'task_def45678'
    expect(objectHrefForAnchor(at(anchors, 0), markdown, root)).toBe('poutine://object/task_def45678')
    delete at(anchors, 0).dataset.objectId
    delete at(anchors, 1).dataset.objectId
    // Same label as the first link. Text matching would return task_abc123xy.
    expect(objectHrefForAnchor(at(anchors, 1), markdown, root)).toBe('poutine://object/task_def45678')
  })
})

describe('paintLinkedTaskRows', () => {
  it('shows the live name, due date and assignee on a task row and leaves a plain checkbox plain', () => {
    const root = mount()
    const onRename = vi.fn()
    const lines = new Map<string, LinkedTaskLineView>([
      ['task_abc123xy', line({ taskId: 'task_abc123xy', name: 'Alpha', dueLabel: 'May 10', assigneeLabel: 'Alex' })],
      ['task_def45678', line({ taskId: 'task_def45678', name: 'Other', status: 'done' })],
    ])
    paintLinkedTaskRows(root, { markdown, lines, onRename })
    const items = Array.from(root.querySelectorAll<HTMLElement>('li[role="checkbox"]'))
    expect(at(items, 0).dataset.taskRow).toBe('live')
    expect(at(items, 0).dataset.taskStatus).toBe('open')
    expect(at(items, 0).querySelector('input')?.value).toBe('Alpha')
    expect(at(items, 0).textContent).toContain('May 10')
    expect(at(items, 0).textContent).toContain('Alex')
    expect(at(items, 1).dataset.taskRow).toBeUndefined()
    expect(at(items, 1).querySelector('input')).toBeNull()
    expect(at(items, 2).dataset.taskStatus).toBe('done')
    expect(at(items, 2).querySelector('input')).toBeNull()

    const input = at(items, 0).querySelector('input')!
    input.value = 'Alpha two'
    input.dispatchEvent(new FocusEvent('blur'))
    expect(onRename).toHaveBeenCalledWith('task_abc123xy', 'Alpha two')
  })

  it('treats only the status gutter of a live row as a status toggle', () => {
    const item = document.createElement('li')
    item.dataset.taskRow = 'live'
    item.dataset.taskId = 'task_abc123xy'
    item.getBoundingClientRect = () => ({ left: 10, width: 200, top: 0, right: 210, bottom: 20, height: 20, x: 10, y: 0, toJSON: () => ({}) })
    const input = document.createElement('input')
    input.className = 'note-task-row-name'
    item.appendChild(input)
    const gutter = { button: 0, clientX: 20, target: item } as unknown as PointerEvent
    expect(taskRowToggleTarget(gutter)).toBe('task_abc123xy')
    expect(taskRowToggleTarget({ ...gutter, clientX: 80 } as PointerEvent)).toBe('')
    expect(taskRowToggleTarget({ ...gutter, target: input } as PointerEvent)).toBe('')
  })
})

describe('paintNoteBacklinkLine', () => {
  it('marks the block of the link on that line, not an earlier link', () => {
    const root = mount()
    const body = '- [ ] [Cached](poutine://object/task_abc123xy)\n- [ ] [Other](poutine://object/task_def45678)'
    const second = paintNoteBacklinkLine(root, body, 1)
    const items = Array.from(root.querySelectorAll<HTMLElement>('li'))
    expect(second).toBe(items[2])
    expect(at(items, 2).getAttribute('data-backlink-line')).toBe('true')
    expect(at(items, 0).hasAttribute('data-backlink-line')).toBe(false)
    expect(paintNoteBacklinkLine(root, body, undefined)).toBeNull()
    expect(root.querySelector('[data-backlink-line]')).toBeNull()
    expect(paintNoteBacklinkLine(root, body, 4)).toBeNull()
  })
})

describe('paintLinkedTaskRows inside a live Lexical editor', () => {
  it('keeps the live row: Lexical leaves it in place, so the repaint settles instead of looping', async () => {
    const { createEditor, $getRoot } = await import('lexical')
    const { ListNode, ListItemNode, $createListNode, $createListItemNode } = await import('@lexical/list')
    const { LinkNode, $createLinkNode } = await import('@lexical/link')
    const { $createTextNode } = await import('lexical')
    document.body.innerHTML = '<div class="mdxeditor-root-contenteditable" contenteditable="true"></div>'
    const root = at(Array.from(document.querySelectorAll<HTMLElement>('.mdxeditor-root-contenteditable')), 0)
    const editor = createEditor({ namespace: 'task-rows', nodes: [ListNode, ListItemNode, LinkNode], onError: (error) => { throw error } })
    editor.setRootElement(root)
    editor.update(() => {
      const list = $createListNode('check')
      const item = $createListItemNode(false)
      item.append($createLinkNode('poutine://object/task_abc123xy').append($createTextNode('Cached')))
      list.append(item)
      $getRoot().clear().append(list)
    }, { discrete: true })
    const lines = new Map<string, LinkedTaskLineView>([['task_abc123xy', line({ taskId: 'task_abc123xy', name: 'Cached', assigneeLabel: 'Alex' })]])
    const paintMarkdown = '- [ ] [Cached](poutine://object/task_abc123xy)'
    let paints = 0
    // The app repaints on every DOM change under the editor (MarkdownBodyEditor's TIN7 observer).
    const repaint = new MutationObserver(() => {
      paints += 1
      if (paints < 200) paintLinkedTaskRows(root, { markdown: paintMarkdown, lines })
    })
    repaint.observe(root, { childList: true, subtree: true, characterData: true })
    paintLinkedTaskRows(root, { markdown: paintMarkdown, lines })
    for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0))
    repaint.disconnect()
    const live = root.querySelector('li .note-task-row-live')?.textContent ?? ''
    editor.setRootElement(null)
    expect(paints).toBeLessThan(5)
    expect(live).toContain('Alex')
  })
})
