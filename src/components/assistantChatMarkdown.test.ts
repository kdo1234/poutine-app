import { describe, expect, it } from 'vitest'
import { missingObjectLabel } from '../domain/liveObjectLabel'
import { chatObjectLinkLabel } from './assistantChatMarkdownLinks'

describe('chat object link labels', () => {
  it('lets a resolved title, including Missing, beat cached link text', () => {
    expect(chatObjectLinkLabel('task_1', 'Old name', 'New name', '')).toBe('New name')
    expect(chatObjectLinkLabel('task_1', 'Old name', missingObjectLabel, '')).toBe(missingObjectLabel)
  })

  it('keeps the cached title or the id while the lookup is blank', () => {
    expect(chatObjectLinkLabel('task_1', 'Old name', '', '')).toBe('Old name')
    expect(chatObjectLinkLabel('task_1', 'task_1', '', '')).toBe('task_1')
    expect(chatObjectLinkLabel('task_1', '', undefined, '')).toBe('task_1')
  })

  it('keeps an open chat title ahead of a resolved label', () => {
    expect(chatObjectLinkLabel('chat_1', 'chat_1', missingObjectLabel, 'Planning')).toBe('Planning')
  })
})
