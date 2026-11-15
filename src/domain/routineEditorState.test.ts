import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import { routineEditorState } from './objectEditorState'
import type { RoutineRecord } from './types'

const record: RoutineRecord = recordWithDefaults('routine', {
  id: 'routine_briefing1',
  name: 'Daily briefing',
  cron: '0 5 * * *',
  enabled: true,
  actionType: 'prompt',
  prompt: 'Summarize my day.',
  modelProvider: 'ollama',
  model: 'llama3',
  createdAt: '2026-07-01T15:00:00.000Z',
  updatedAt: '2026-07-01T15:00:00.000Z',
  pinned: false,
  archived: false,
})

function stateWithDrafts(drafts: Record<string, unknown>) {
  return routineEditorState(record, {
    routineRecords: [record],
    draftField: <T,>(key: string, field: string, fallback: T) => (key === record.id && field in drafts ? drafts[field] : fallback) as T,
  })
}

describe('routineEditorState dirty tracking', () => {
  it('is clean with no drafts', () => {
    expect(stateWithDrafts({}).dirty).toBe(false)
  })

  it.each([
    ['modelProvider', 'openai'],
    ['model', 'gpt-routine'],
    ['modelBaseUrl', 'http://models.local/v1'],
    ['actionType', 'sandbox'],
  ])('a model/action-only edit (%s) marks the routine dirty so it saves', (field, value) => {
    expect(stateWithDrafts({ [field]: value }).dirty).toBe(true)
  })
})
