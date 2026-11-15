import { describe, expect, it } from 'vitest'
import { POUTINE_VIEW_BLOCK_LANGUAGE, parsePoutineViewBlock, poutineViewTaskTemplateMarkdown } from '../domain/poutineViewBlock'
import { commitLiveTableKind, liveTableMarkdown, registerLiveTableTarget, runInsertLiveTable } from './noteLiveTableCommand'

describe('live table insert', () => {
  it('inserts the task template through the one non-domain caller, and another kind as its own table', () => {
    const task = liveTableMarkdown('task')
    expect(task).toBe(poutineViewTaskTemplateMarkdown())
    expect(task.startsWith(`\`\`\`${POUTINE_VIEW_BLOCK_LANGUAGE}\n`)).toBe(true)
    expect(parsePoutineViewBlock(task.slice(task.indexOf('\n') + 1, task.lastIndexOf('\n```')))).toMatchObject({ ok: true })
    const note = liveTableMarkdown('note')
    expect(note).toContain('kind: note')
    expect(note).not.toContain('kind: task')
  })

  it('asks the focused editor for a kind, then inserts that kind', () => {
    const inserted: string[] = []
    let opened = 0
    const release = registerLiveTableTarget({
      insert: (markdown) => { inserted.push(markdown) },
      openKindMenu: () => { opened += 1 },
    })
    expect(runInsertLiveTable()).toBe(true)
    expect(opened).toBe(1)
    expect(inserted).toEqual([])
    expect(commitLiveTableKind('note')).toBe(true)
    expect(inserted[0]).toContain('kind: note')
    release()
    expect(runInsertLiveTable()).toBe(false)
  })
})
