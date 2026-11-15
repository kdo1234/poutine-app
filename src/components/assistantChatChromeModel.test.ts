import { describe, expect, it } from 'vitest'
import { untitledChatTitle } from '../domain/chatSearch'
import { chatDisplayTitle, chatTabTitleText, isPlaceholderChatTitle } from './assistantChatChromeModel'

describe('chat display title', () => {
  it('treats placeholder words, including chat, as untitled when a saved title exists', () => {
    expect(isPlaceholderChatTitle('chat')).toBe(true)
    expect(isPlaceholderChatTitle('Chat')).toBe(true)
    expect(chatDisplayTitle('chat', 'Standup')).toBe('Standup')
    expect(chatDisplayTitle('Standup', 'Other')).toBe('Standup')
    expect(chatDisplayTitle('chat', '')).toBe('chat')
  })
})

describe('chat tab title', () => {
  it('a chat titled Conversation keeps it', () => {
    expect(chatTabTitleText('Conversation')).toBe('Conversation')
  })

  it('an empty title is New Chat', () => {
    expect(chatTabTitleText('  ')).toBe(untitledChatTitle)
    expect(untitledChatTitle).toBe('New Chat')
  })
})
