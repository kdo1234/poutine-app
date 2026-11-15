import { useEffect, useRef } from 'react'
import { announceAppStatus } from './appNoticeStore'

/** The parts of a chat thread message the announcement reads (assistant-ui's ThreadMessage fits). */
type AnnouncedMessage = {
  role: string
  status?: { type: string }
  content: readonly { type: string; text?: string }[]
}

const firstSentenceMaxLength = 160

/** The first sentence of a reply's text, cut at the sentence end or a word near `firstSentenceMaxLength`. */
function firstSentence(text: string): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  const end = /[.!?](?=\s|$)/u.exec(flat)
  const sentence = end ? flat.slice(0, end.index + 1) : flat
  if (sentence.length <= firstSentenceMaxLength) return sentence
  const cut = sentence.slice(0, firstSentenceMaxLength)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 1))}…`
}

/**
 * The error line under an assistant message (AI2, M1): when part of the reply had arrived before
 * the model failed, the kept text is marked "Reply interrupted." so a cut-off answer never looks
 * complete; with no text the line is the error alone.
 */
export function chatReplyErrorLine(error: string, partialText: string): string {
  if (!error) return ''
  return partialText.trim() ? `Reply interrupted. ${error}` : error
}

/**
 * What the status region says when a reply finishes (A11-5): "Reply ready." and its first
 * sentence, or "Reply interrupted." when it stopped early (AI2). Empty when there is no reply.
 */
export function chatReplyAnnouncement(messages: readonly AnnouncedMessage[]): string {
  const reply = [...messages].reverse().find((message) => message.role === 'assistant')
  if (!reply) return ''
  if (reply.status?.type === 'incomplete') return 'Reply interrupted.'
  const text = reply.content.filter((part) => part.type === 'text').map((part) => part.text ?? '').join(' ')
  const sentence = firstSentence(text)
  return sentence ? `Reply ready. ${sentence}` : 'Reply ready.'
}

/**
 * Announces a finished reply through the notify owner's polite status region (A11-5): the
 * thread itself never announces streaming text, only this one line when the run ends.
 */
export function useChatReplyAnnouncement(messages: readonly AnnouncedMessage[], isRunning: boolean) {
  const wasRunning = useRef(isRunning)
  useEffect(() => {
    if (wasRunning.current && !isRunning) {
      const text = chatReplyAnnouncement(messages)
      if (text) announceAppStatus(text)
    }
    wasRunning.current = isRunning
  }, [isRunning, messages])
}
