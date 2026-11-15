import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { resetAppNoticesForTest, useAppStatusAnnouncement } from './appNoticeStore'
import { chatReplyAnnouncement, chatReplyErrorLine, useChatReplyAnnouncement } from './useChatReplyAnnouncement'

const reply = (text: string, status = 'complete') => ({ role: 'assistant', status: { type: status }, content: [{ type: 'text', text }] })
const question = { role: 'user', content: [{ type: 'text', text: 'Hi?' }] }

afterEach(() => resetAppNoticesForTest())

describe('chat reply announcements (A11-5)', () => {
  it.each([
    ['a finished reply reads its first sentence', [question, reply('Here is the plan. Step one follows.')], 'Reply ready. Here is the plan.'],
    ['a reply with no sentence end reads all of a short text', [question, reply('Done')], 'Reply ready. Done'],
    ['a long first sentence is cut at a word', [reply(`${'word '.repeat(60)}end.`)], `Reply ready. ${'word '.repeat(32).trim()}…`],
    ['an interrupted reply says so', [question, reply('Half', 'incomplete')], 'Reply interrupted.'],
    ['a reply with no text is still ready', [reply('')], 'Reply ready.'],
    ['no reply says nothing', [question], ''],
  ])('%s', (_name, messages, expected) => {
    expect(chatReplyAnnouncement(messages)).toBe(expected)
  })

  it('announces once when the run ends, never while it streams', () => {
    const { result, rerender } = renderHook(({ messages, running }) => {
      useChatReplyAnnouncement(messages, running)
      return useAppStatusAnnouncement()
    }, { initialProps: { messages: [question, reply('Wor', 'running')], running: true } })
    rerender({ messages: [question, reply('Working on it', 'running')], running: true })
    expect(result.current.text).toBe('')
    rerender({ messages: [question, reply('All set. More text.')], running: false })
    expect(result.current.text).toBe('Reply ready. All set.')
  })
})

describe('chat reply error line (AI2)', () => {
  it('marks kept partial text as interrupted and leaves an error with no text alone', () => {
    expect(chatReplyErrorLine('Ollama stopped before the reply finished.', 'Half an answer')).toBe('Reply interrupted. Ollama stopped before the reply finished.')
    expect(chatReplyErrorLine('Ollama is unavailable for qwen.', '  ')).toBe('Ollama is unavailable for qwen.')
    expect(chatReplyErrorLine('', 'text')).toBe('')
  })
})
