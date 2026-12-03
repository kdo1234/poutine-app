import { describe, expect, it } from 'vitest'
import { closeWithLostEditsQuestion } from './closeWithLostEdits'
import type { FieldProblem } from './objectFormModel'
import type { WorkspacePanel } from './types'

const note = (id: string): WorkspacePanel => ({ id: `note:${id}`, vaultId: 'vault_test', type: 'note', noteId: id })

describe('closeWithLostEditsQuestion (A5)', () => {
  it('asks about one tab with Keep editing as the cancel choice', () => {
    const question = closeWithLostEditsQuestion([note('a')])
    expect(question.title).toBe('Close without saving?')
    expect(question.message.startsWith('This tab has')).toBe(true)
    expect(question.cancelTitle).toBe('Keep editing')
    expect(question.confirmTitle).toBe('Close and discard')
  })

  it('counts several tabs', () => {
    const question = closeWithLostEditsQuestion([note('a'), note('b'), note('c')])
    expect(question.title).toBe('Close without saving?')
    expect(question.message.startsWith('3 tabs have')).toBe(true)
    expect(question.cancelTitle).toBe('Keep editing')
    expect(question.confirmTitle).toBe('Close and discard')
  })

  it('names each failing field on its own line (SAVE-VALID)', () => {
    const task: WorkspacePanel = { id: 'task:task_a', vaultId: 'vault_test', type: 'task', taskId: 'task_a' }
    const name: FieldProblem = { field: 'name', label: 'Name', message: 'Name must not be empty.' }
    const question = closeWithLostEditsQuestion([task], () => [name])
    expect(question.message).toBe("This tab has changes that can't be saved until you correct:\nName must not be empty.\n\nClosing discards them.")
    const several = closeWithLostEditsQuestion([task, note('b')], (panel) => (panel.type === 'task' ? [name] : []))
    expect(several.message.split('\n')).toContain('Task: Name must not be empty.')
  })
})
