import { describe, expect, it } from 'vitest'
import {
  applyTaskNamesToNoteCheckboxes,
  applyTaskStatusesToNoteCheckboxes,
  linkNoteCheckboxToTask,
  noteCheckboxItemAt,
  parseNoteCheckboxItems,
  relocateNoteCheckbox,
  renamedNoteCheckboxTasks,
  taskStatusForCheckboxState,
  toggledNoteCheckboxTasks,
  addedCheckboxTaskId,
  deletedLinkedCheckboxTasks,
  promotedTasksDropped,
  unlinkNoteCheckboxTask,
} from './noteCheckboxTasks'
import type { TaskStatus } from './types'
import { at } from '../test/at';

const linkedBody = [
  '# Groceries',
  '',
  '- [ ] Buy milk',
  '- [x] [Call plumber](poutine://object/task_abc)',
  '- regular bullet',
  '- [ ] Send invoice [Send invoice](poutine://object/task_def)',
].join('\n')

describe('parseNoteCheckboxItems', () => {
  it('extracts text, checked state, and trailing task links', () => {
    const items = parseNoteCheckboxItems(linkedBody)
    // The plain bullet shares a list with checkboxes, so the editor renders it as one too.
    expect(items).toHaveLength(4)
    expect(items[0]).toMatchObject({ lineIndex: 2, checkboxIndex: 0, checked: false, label: 'Buy milk', taskId: undefined })
    expect(items[1]).toMatchObject({ lineIndex: 3, checkboxIndex: 1, checked: true, label: 'Call plumber', taskId: 'task_abc' })
    expect(items[2]).toMatchObject({ lineIndex: 4, checkboxIndex: 2, checked: false, label: 'regular bullet', taskId: undefined })
    expect(items[3]).toMatchObject({ lineIndex: 5, checkboxIndex: 3, checked: false, label: 'Send invoice Send invoice', taskId: 'task_def' })
  })

  it('supports numbered, starred, and indented checkbox markers', () => {
    const items = parseNoteCheckboxItems('1. [x] one\n  * [ ] two\n+ [X] three')
    expect(items.map((item) => item.checked)).toEqual([true, false, true])
    expect(items.map((item) => item.label)).toEqual(['one', 'two', 'three'])
  })

  it('ignores checkbox-looking lines inside fenced code blocks', () => {
    const body = '- [ ] real\n```\n- [ ] fake\n```\n- [x] also real'
    expect(parseNoteCheckboxItems(body).map((item) => item.label)).toEqual(['real', 'also real'])
  })

  it('does not treat non-task object links as task links', () => {
    const items = parseNoteCheckboxItems('- [ ] read [My note](poutine://object/note_123)')
    expect(at(items, 0).taskId).toBeUndefined()
    expect(at(items, 0).label).toBe('read My note')
  })

  it('finds items by checkbox index', () => {
    expect(noteCheckboxItemAt(linkedBody, 1)?.taskId).toBe('task_abc')
    expect(noteCheckboxItemAt(linkedBody, 9)).toBeUndefined()
  })
})

describe('linkNoteCheckboxToTask', () => {
  it('rewrites the label into a task object link', () => {
    const result = linkNoteCheckboxToTask('- [ ] Buy milk', 0, { id: 'task_new', name: 'Buy milk' })
    expect(result.changed).toBe(true)
    expect(result.body).toBe('- [ ] [Buy milk](poutine://object/task_new)')
    const item = at(parseNoteCheckboxItems(result.body), 0)
    expect(item.taskId).toBe('task_new')
    expect(item.label).toBe('Buy milk')
  })

  it('preserves checked state and indentation', () => {
    const result = linkNoteCheckboxToTask('  - [x] Ship it', 0, { id: 'task_new', name: 'Ship it' })
    expect(result.body).toBe('  - [x] [Ship it](poutine://object/task_new)')
  })

  it('is a no-op for already-linked or non-checkbox lines', () => {
    const linked = '- [ ] [Buy milk](poutine://object/task_a)'
    expect(linkNoteCheckboxToTask(linked, 0, { id: 'task_b', name: 'Buy milk' })).toEqual({ body: linked, changed: false })
    expect(linkNoteCheckboxToTask('plain text', 0, { id: 'task_b', name: 'X' }).changed).toBe(false)
    expect(linkNoteCheckboxToTask('- [ ] Milk', 5, { id: 'task_b', name: 'X' }).changed).toBe(false)
  })
})

describe('taskStatusForCheckboxState', () => {
  it('maps checked to done and unchecked-done to open', () => {
    expect(taskStatusForCheckboxState(true, 'new')).toBe('done')
    expect(taskStatusForCheckboxState(true, 'open')).toBe('done')
    expect(taskStatusForCheckboxState(true, 'done')).toBeNull()
    expect(taskStatusForCheckboxState(false, 'done')).toBe('open')
    expect(taskStatusForCheckboxState(false, 'open')).toBeNull()
    expect(taskStatusForCheckboxState(false, 'new')).toBeNull()
  })
})

describe('toggledNoteCheckboxTasks (J3-1, TIN1)', () => {
  const box = (checked: boolean, id = 'task_abc', title = 'Pay rent') => `- [${checked ? 'x' : ' '}] [${title}](poutine://object/${id})`
  const lines = (...items: string[]) => items.join('\n')

  it.each([
    ['the first occurrence', lines(box(false), box(false)), lines(box(true), box(false)), [{ taskId: 'task_abc', checked: true }]],
    // J3-1: a task linked by two checkboxes; ticking the SECOND one was lost and reverted.
    ['the second occurrence', lines(box(false), box(false)), lines(box(false), box(true)), [{ taskId: 'task_abc', checked: true }]],
    ['an untick of a later occurrence', lines(box(true), 'text', box(true)), lines(box(true), 'text', box(false)), [{ taskId: 'task_abc', checked: false }]],
    ['two tasks at once', lines(box(false), box(true, 'task_def')), lines(box(true), box(false, 'task_def')), [{ taskId: 'task_abc', checked: true }, { taskId: 'task_def', checked: false }]],
    ['a duplicated line (no flip)', box(false), lines(box(false), box(false)), []],
    ['a removed duplicate (no flip)', lines(box(true), box(false)), box(true), []],
    ['a new link (no previous state)', '- [ ] Pay rent', box(true), []],
    ['text edits only', lines(box(true), 'a'), lines(box(true), 'ab'), []],
    // S27: reported without a state, so the caller re-projects those lines from the task.
    ['opposite flips of one task (no clear intent)', lines(box(true), box(false)), lines(box(false), box(true)), [{ taskId: 'task_abc', checked: null }]],
    ['every occurrence flipped while a line was added', lines(box(false), box(false)), lines(box(true), 'x', box(true), box(true)), [{ taskId: 'task_abc', checked: true }]],
  ])('reports %s', (_name, before, after, expected) => {
    expect(toggledNoteCheckboxTasks(before, after)).toEqual(expected)
  })
})

describe('unlinkNoteCheckboxTask / relinking a dead link (TIN5)', () => {
  it('turns every line linking the task back into a plain checkbox, keeping its text and state', () => {
    const body = '- [x] [Pay **rent**](poutine://object/task_gone)\n- [ ] See [docs](https://example.com) [task](poutine://object/task_gone)\n- [ ] [Other](poutine://object/task_kept)'
    expect(unlinkNoteCheckboxTask(body, 'task_gone')).toEqual({
      changed: true,
      body: '- [x] Pay **rent**\n- [ ] See [docs](https://example.com)\n- [ ] [Other](poutine://object/task_kept)',
    })
    expect(unlinkNoteCheckboxTask(body, 'task_none')).toEqual({ changed: false, body })
  })

  it('only unlinks the given line when one is named', () => {
    const body = '- [ ] [A](poutine://object/task_gone)\n- [ ] [A](poutine://object/task_gone)'
    expect(unlinkNoteCheckboxTask(body, 'task_gone', 1).body).toBe('- [ ] [A](poutine://object/task_gone)\n- [ ] A')
  })

  it('re-links a dead link to a new task and relocates it by text and old link', () => {
    const body = '# Note\n- [ ] [Pay rent](poutine://object/task_gone)'
    const item = noteCheckboxItemAt(body, 0)!
    const moved = `intro\n${body}`
    const target = relocateNoteCheckbox(moved, item)
    expect(target?.lineIndex).toBe(2)
    expect(linkNoteCheckboxToTask(moved, 2, { id: 'task_new', name: 'Pay rent' }, { replacing: 'task_gone' }).body)
      .toBe('intro\n# Note\n- [ ] [Pay rent](poutine://object/task_new)')
    expect(linkNoteCheckboxToTask(moved, 2, { id: 'task_new', name: 'Pay rent' }).changed).toBe(false)
  })

  it('uses options.text when re-linking a dead task link', () => {
    const body = '- [ ] [Buy milk tomorrow](poutine://object/task_gone)'
    expect(linkNoteCheckboxToTask(body, 0, { id: 'task_1', name: 'Buy milk' }, { replacing: 'task_gone', text: 'Buy milk' }).body)
      .toBe('- [ ] [Buy milk](poutine://object/task_1)')
  })
})

describe('TIN9 promote undo, unlink and a deleted linked line', () => {
  const linked = '- [ ] [Buy milk](poutine://object/task_milk)'
  const plain = '- [ ] Buy milk'

  it('names a promoted task once, and only the task an undo dropped', () => {
    expect(addedCheckboxTaskId(plain, linked)).toBe('task_milk')
    expect(addedCheckboxTaskId(plain, plain)).toBeUndefined()
    expect(addedCheckboxTaskId(plain, `${linked}\n- [ ] [Eggs](poutine://object/task_eggs)`)).toBeUndefined()
    const promoted = new Set(['task_milk', 'task_eggs'])
    expect(promotedTasksDropped(linked, plain, promoted)).toEqual(['task_milk'])
    expect(promotedTasksDropped(linked, linked, promoted)).toEqual([])
  })

  it('treats a removed linked line as deleted and an unlinked line as kept', () => {
    expect(deletedLinkedCheckboxTasks(`${linked}\n- [ ] Eggs`, '- [ ] Eggs')).toEqual(['task_milk'])
    expect(deletedLinkedCheckboxTasks(linked, plain)).toEqual([])
    expect(deletedLinkedCheckboxTasks(linked, '- [x] Buy milk')).toEqual(['task_milk'])
  })
})

describe('applyTaskStatusesToNoteCheckboxes', () => {
  it('rewrites checkbox states from task statuses', () => {
    const statuses: Record<string, TaskStatus> = { task_abc: 'open', task_def: 'done' }
    const result = applyTaskStatusesToNoteCheckboxes(linkedBody, (id) => statuses[id])
    expect(result.changed).toBe(true)
    const items = parseNoteCheckboxItems(result.body)
    expect(at(items, 0).checked).toBe(false) // unlinked untouched
    expect(at(items, 1).checked).toBe(false) // open → unchecked
    expect(at(items, 3).checked).toBe(true) // done → checked
    expect(result.body.split('\n')[4]).toBe('- regular bullet') // plain item untouched
  })

  it('is idempotent and reports no change when already in sync', () => {
    const statuses: Record<string, TaskStatus> = { task_abc: 'open', task_def: 'done' }
    const once = applyTaskStatusesToNoteCheckboxes(linkedBody, (id) => statuses[id])
    const twice = applyTaskStatusesToNoteCheckboxes(once.body, (id) => statuses[id])
    expect(twice.changed).toBe(false)
    expect(twice.body).toBe(once.body)
  })

  it('leaves unknown task links untouched', () => {
    const result = applyTaskStatusesToNoteCheckboxes(linkedBody, () => undefined)
    expect(result.changed).toBe(false)
    expect(result.body).toBe(linkedBody)
  })
})

describe('bracket-escaped task link titles', () => {
  it('recognises a task link whose title contains escaped brackets', () => {
    const linked = linkNoteCheckboxToTask('- [ ] Fix [urgent] bug', 0, { id: 'task_1', name: 'Fix [urgent] bug' })
    expect(linked.body).toBe('- [ ] [Fix \\[urgent\\] bug](poutine://object/task_1)')
    const item = at(parseNoteCheckboxItems(linked.body), 0)
    expect(item).toMatchObject({ taskId: 'task_1', label: 'Fix [urgent] bug' })
    expect(linkNoteCheckboxToTask(linked.body, 0, { id: 'task_2', name: 'dup' }).changed).toBe(false)
  })
})

describe('markdown-structure checklist parsing (mdast, matches the rich editor)', () => {
  it('returns no items for a huge note that has no checkbox marker', () => {
    const body = 'Discussed the release plan and the open questions.\n'.repeat(100_000)
    expect(parseNoteCheckboxItems(body)).toEqual([])
  })

  it('counts every item of a list that has any checkbox, like the rendered check list', () => {
    const body = '- [ ] a\n- b\n- [ ] c'
    const items = parseNoteCheckboxItems(body)
    expect(items.map((item) => [item.checkboxIndex, item.label, item.checked])).toEqual([[0, 'a', false], [1, 'b', false], [2, 'c', false]])
    expect(noteCheckboxItemAt(body, 1)?.label).toBe('b')
    expect(noteCheckboxItemAt(body, 2)?.label).toBe('c')
  })

  it('respects fence character and length', () => {
    expect(parseNoteCheckboxItems('```\n~~~\n- [ ] inside\n```\n- [ ] after').map((item) => item.label)).toEqual(['after'])
    expect(parseNoteCheckboxItems('````\n```\n- [ ] in4\n```\n````\n- [ ] after4').map((item) => item.label)).toEqual(['after4'])
  })

  it('does not treat indented code as checkboxes', () => {
    expect(parseNoteCheckboxItems('Intro\n\n    - [ ] code\n\n- [ ] real').map((item) => item.label)).toEqual(['real'])
  })

  it('includes blockquoted and nested items in document (rendered) order', () => {
    expect(parseNoteCheckboxItems('> - [ ] quoted\n\n- [ ] after').map((item) => item.label)).toEqual(['quoted', 'after'])
    const nested = '- [ ] top\n  - nested plain\n  - [x] nested check\n- [ ] last'
    expect(parseNoteCheckboxItems(nested).map((item) => [item.label, item.checked])).toEqual([
      ['top', false], ['nested plain', false], ['nested check', true], ['last', false],
    ])
    const projected = applyTaskStatusesToNoteCheckboxes('> - [ ] [Q](poutine://object/task_q)', () => 'done')
    expect(projected.body).toBe('> - [x] [Q](poutine://object/task_q)')
  })

  it('recognises a task link anywhere in the item, not only at the end', () => {
    const body = '- [ ] [T](poutine://object/task_1) tomorrow'
    expect(at(parseNoteCheckboxItems(body), 0).taskId).toBe('task_1')
    expect(linkNoteCheckboxToTask(body, 0, { id: 'task_2', name: 'dup' }).changed).toBe(false)
  })

  it('preserves CRLF line endings when linking and projecting', () => {
    const body = '# List\r\n\r\n- [ ] one\r\n- [ ] [Two](poutine://object/task_2)\r\n'
    const linked = linkNoteCheckboxToTask(body, 2, { id: 'task_1', name: 'one' }).body
    const projected = applyTaskStatusesToNoteCheckboxes(linked, () => 'done').body
    expect(projected).toBe('# List\r\n\r\n- [x] [one](poutine://object/task_1)\r\n- [x] [Two](poutine://object/task_2)\r\n')
  })

  it('keeps inline formatting when promoting and names the task in plain text', () => {
    const body = '- [ ] Call **Bob** _tomorrow_'
    expect(at(parseNoteCheckboxItems(body), 0).label).toBe('Call Bob tomorrow')
    expect(linkNoteCheckboxToTask(body, 0, { id: 'task_1', name: 'Call Bob tomorrow' }).body)
      .toBe('- [ ] [Call **Bob** _tomorrow_](poutine://object/task_1)')
  })

  it('wraps an item that already contains a link, and still reads an appended task link', () => {
    const body = '- [ ] Call Bob re [doc](https://x.y)'
    expect(at(parseNoteCheckboxItems(body), 0).label).toBe('Call Bob re doc')
    const linked = linkNoteCheckboxToTask(body, 0, { id: 'task_1', name: 'Call Bob re doc' }).body
    expect(linked).toBe('- [ ] [Call Bob re \\[doc\\](https://x.y)](poutine://object/task_1)')
    expect(at(parseNoteCheckboxItems(linked), 0).taskId).toBe('task_1')
    const legacy = '- [ ] Call Bob re [doc](https://x.y) [task](poutine://object/task_1)'
    expect(at(parseNoteCheckboxItems(legacy), 0).taskId).toBe('task_1')
  })

  it('adds the missing checkbox marker when linking a plain item of a check list', () => {
    const linked = linkNoteCheckboxToTask('- [ ] a\n- b', 1, { id: 'task_b', name: 'b' }).body
    expect(linked).toBe('- [ ] a\n- [ ] [b](poutine://object/task_b)')
  })
})

describe('task name cache (TIN7)', () => {
  const line = (name: string, id = 'task_1') => `- [ ] [${name}](poutine://object/${id})`

  it('rewrites a row-cache link to the live name and leaves an appended task link alone', () => {
    expect(applyTaskNamesToNoteCheckboxes(line('Old'), () => 'Pay rent').body).toBe(line('Pay rent'))
    const appended = '- [ ] Call Bob re [doc](https://x.y) [task](poutine://object/task_1)'
    expect(applyTaskNamesToNoteCheckboxes(appended, () => 'Pay rent')).toEqual({ body: appended, changed: false })
    expect(applyTaskNamesToNoteCheckboxes(line('Pay rent'), () => 'Pay rent').changed).toBe(false)
  })

  it('reports a renamed row and ignores a line that merely disagrees, or two lines renamed apart', () => {
    expect(renamedNoteCheckboxTasks(line('Old'), line('Pay rent'))).toEqual([{ taskId: 'task_1', name: 'Pay rent' }])
    expect(renamedNoteCheckboxTasks(`${line('Old')}\nNotes`, `${line('Old')}\nNotes and more`)).toEqual([])
    expect(renamedNoteCheckboxTasks(`${line('A')}\n${line('A')}`, `${line('B')}\n${line('C')}`)).toEqual([])
    expect(renamedNoteCheckboxTasks(line('Old'), line('Pay rent', 'task_2'))).toEqual([])
  })
})

describe('taskStatusForCheckboxState round trip', () => {
  it('restores the status a task had before it was checked', () => {
    expect(taskStatusForCheckboxState(false, 'done', 'new')).toBe('new')
    expect(taskStatusForCheckboxState(false, 'done', 'open')).toBe('open')
    expect(taskStatusForCheckboxState(false, 'done')).toBe('open')
  })
})
