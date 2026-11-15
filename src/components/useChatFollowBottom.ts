import { useEffect, useMemo, useRef, type RefObject } from 'react'
import type { ThreadMessage } from '@assistant-ui/react'
import { requestFrame } from '../platform/animationFrame'
import { isChatScrolledToBottom, scrollChatElementToBottom } from './AssistantChatScrollModel'
import { chatScrollMetrics, recordChatScrollDiagnostic } from './chatScrollDiagnostics'

/** Changes when a message is added (Send, a dequeued prompt, a reply starting) or the latest reply grows or ends. */
/** How much the reply has written: its parts and their text, so streaming within one part still counts as growth. */
function replyTextLength(message: ThreadMessage): string {
  const text = message.content.reduce((sum, part) => sum + ('text' in part && typeof part.text === 'string' ? part.text.length : 0), 0)
  return `${message.content.length}/${text}`
}

export function chatFollowSignature(messages: readonly ThreadMessage[], isRunning: boolean) {
  const latest = messages.at(-1)
  const latestAssistant = [...messages].reverse().find((message) => message.role === 'assistant')
  return [
    isRunning ? 'running' : 'idle',
    messages.length,
    latest?.id ?? '',
    latestAssistant?.id ?? '',
    latestAssistant ? replyTextLength(latestAssistant) : 0,
    latestAssistant?.status?.type ?? '',
    latestAssistant?.status && 'reason' in latestAssistant.status ? latestAssistant.status.reason : '',
  ].join(':')
}

/**
 * Keeps the chat at the bottom while the person is at the bottom: on Send, when a queued prompt goes
 * out, while a reply streams, and when content grows (a message re-measures, an image loads). Once they
 * scroll up to read, nothing moves until they come back to the bottom.
 */
export function useChatFollowBottom(scrollRef: RefObject<HTMLDivElement | null>, messages: readonly ThreadMessage[], isRunning: boolean) {
  const userWasAtBottomRef = useRef(true)
  const touchActiveRef = useRef(false)
  const signature = useMemo(() => chatFollowSignature(messages, isRunning), [isRunning, messages])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return undefined
    // Only a scroll UP leaves the bottom. Content that grows between a follow scroll and its scroll
    // event leaves the view short of the bottom without the person moving, and must not stop the follow.
    let lastTop = element.scrollTop
    let lastHeight = element.scrollHeight
    const update = () => {
      const top = element.scrollTop
      const height = element.scrollHeight
      if (isChatScrolledToBottom(element)) userWasAtBottomRef.current = true
      // Away from the bottom: the person moved, unless only the content grew under a view that did not go up.
      else if (top < lastTop - 2 || height <= lastHeight) userWasAtBottomRef.current = false
      lastTop = top
      lastHeight = height
      recordChatScrollDiagnostic('follow_bottom_scroll_observed', {
        atBottom: userWasAtBottomRef.current,
        metrics: chatScrollMetrics(element),
      }, { throttleMs: 500, key: 'follow_bottom_scroll_observed' })
    }
    // The first read is the real position: a chat that opens scrolled up is not followed.
    userWasAtBottomRef.current = isChatScrolledToBottom(element)
    update()
    element.addEventListener('scroll', update, { passive: true })
    const startTouch = () => {
      touchActiveRef.current = true
      userWasAtBottomRef.current = false
      recordChatScrollDiagnostic('touch_scroll_start', {
        metrics: chatScrollMetrics(element),
      })
    }
    const endTouch = () => {
      touchActiveRef.current = false
      update()
      recordChatScrollDiagnostic('touch_scroll_end', {
        atBottom: userWasAtBottomRef.current,
        metrics: chatScrollMetrics(element),
      })
    }
    element.addEventListener('touchstart', startTouch, { passive: true })
    element.addEventListener('touchend', endTouch, { passive: true })
    element.addEventListener('touchcancel', endTouch, { passive: true })
    // Content that grows without a new message (re-measured rows, images) keeps a follower at the bottom.
    // The message list can be mounted or replaced after this hook runs, so new children are observed too.
    const resized = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
        if (userWasAtBottomRef.current && !touchActiveRef.current) scrollChatElementToBottom(element, 'auto', 'follow_bottom_resize')
      })
      : null
    const observeChildren = () => { for (const child of Array.from(element.children)) resized?.observe(child) }
    // The scroller itself shrinks and grows as the composer or the working line changes size.
    resized?.observe(element)
    observeChildren()
    const replaced = resized && typeof MutationObserver === 'function' ? new MutationObserver(observeChildren) : null
    replaced?.observe(element, { childList: true })
    return () => {
      element.removeEventListener('scroll', update)
      element.removeEventListener('touchstart', startTouch)
      element.removeEventListener('touchend', endTouch)
      element.removeEventListener('touchcancel', endTouch)
      resized?.disconnect()
      replaced?.disconnect()
    }
  }, [scrollRef])

  useEffect(() => {
    if (!userWasAtBottomRef.current) return undefined
    const element = scrollRef.current
    if (!element) return undefined
    let cancelled = false
    requestFrame(() => {
      if (cancelled || touchActiveRef.current || !userWasAtBottomRef.current) {
        recordChatScrollDiagnostic('follow_bottom_skipped', {
          cancelled,
          touchActive: touchActiveRef.current,
          atBottom: userWasAtBottomRef.current,
          signature,
          metrics: chatScrollMetrics(element),
        }, { throttleMs: 500, key: 'follow_bottom_skipped' })
        return
      }
      // Instant, not smooth: a smooth scroll still under way when the next streamed text lands reads as
      // "scrolled up" and would stop the follow.
      scrollChatElementToBottom(element, 'auto', 'follow_bottom')
    })
    return () => {
      cancelled = true
    }
  }, [scrollRef, signature])
}
