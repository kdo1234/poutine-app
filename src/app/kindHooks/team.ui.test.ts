import { describe, expect, it } from 'vitest'
import { editorStateOverRecords } from './tests/editorStateContext'
import { teamUiHooks } from './team.ui'

describe('team editorState', () => {
  it('team editorState reads its drafts and records', () => {
    const { saved, edited } = editorStateOverRecords('team', teamUiHooks.editorState, false)
    expect(edited.dirty).toBe(true)
    expect(saved.dirty).toBe(false)
  })
})
