import { describe, expect, it } from 'vitest'
import { taskChecklistDropMarkdown } from './taskChecklistDrop'

describe('task checklist drop', () => {
  it('turns a task dropped on a checklist into a linked task line', () => {
    const link = '[Review](poutine://object/task_abc123xy)'
    expect(taskChecklistDropMarkdown('task', link, true)).toBe(`\n\n- [ ] ${link}\n\n`)
    expect(taskChecklistDropMarkdown('task', link, false)).toBeNull()
    expect(taskChecklistDropMarkdown('note', link, true)).toBeNull()
    expect(taskChecklistDropMarkdown('chat', link, true)).toBeNull()
  })
})
