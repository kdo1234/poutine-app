import { afterEach, describe, expect, it } from 'vitest'
import { focusPanelRenameTarget, panelHasTitleField, renameTargetProps } from './renameFlow'

function mount(html: string) {
  document.body.innerHTML = html
  return document.body
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('the Rename command (#17)', () => {
  it('focuses and selects the panel title field, only inside that panel', () => {
    mount(`
      <div data-panel-id="task:one"><input aria-label="Name" value="Old name" /><input data-rename-target="true" value="Task one" /></div>
      <div data-panel-id="task:two"><input data-rename-target="true" value="Task two" /></div>`)
    expect(focusPanelRenameTarget('task:one')).toBe(true)
    const input = document.activeElement as HTMLInputElement
    expect(input.value).toBe('Task one')
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'Task one'.length])
  })

  it('selects the first line of a rich-text title (a note) and does nothing in a panel without a title field', () => {
    mount(`
      <div data-panel-id="note:one"><div data-rename-target="true"><div contenteditable="true"><h1>Note title</h1><p>Body</p></div></div></div>
      <div data-panel-id="list:tasks"><input value="Search" /></div>`)
    expect(focusPanelRenameTarget('note:one')).toBe(true)
    expect(document.getSelection()?.toString()).toBe('Note title')
    expect(focusPanelRenameTarget('list:tasks')).toBe(false)
  })

  it('applies to object and chat panels, not list or tool panels', () => {
    expect(['task', 'note', 'person', 'chat'].map((type) => panelHasTitleField({ type }))).toEqual([true, true, true, true])
    expect(['list', 'welcome', 'utility', 'raw'].map((type) => panelHasTitleField({ type }))).toEqual([false, false, false, false])
    expect(renameTargetProps()).toEqual({ 'data-rename-target': 'true' })
    expect(renameTargetProps(false)).toEqual({})
  })
})
