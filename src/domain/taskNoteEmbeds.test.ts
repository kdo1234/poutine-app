import { describe, expect, it } from 'vitest'
import { poutineViewTaskTemplateMarkdown } from './poutineViewBlock'
import { taskLiveTableMarkdown } from './taskNoteEmbeds'

describe('task live table', () => {
  it('supplies the task live-table template and nothing for another kind', () => {
    expect(taskLiveTableMarkdown('task')).toBe(poutineViewTaskTemplateMarkdown())
    expect(taskLiveTableMarkdown('note')).toBeNull()
  })
})
