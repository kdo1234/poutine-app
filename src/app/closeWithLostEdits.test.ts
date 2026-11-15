import { describe, expect, it } from 'vitest'
import { closeWithLostEditsQuestion } from './closeWithLostEdits'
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
})
