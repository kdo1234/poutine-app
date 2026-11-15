import { renderHook, waitFor } from '@testing-library/react'
import type { ThreadMessage } from '@assistant-ui/react'
import { describe, expect, it, vi } from 'vitest'
import { chatFollowSignature, useChatFollowBottom } from './useChatFollowBottom'

/** A scroller whose height the test sets, as the chat's `.messages` element grows. */
function scroller(height: number, client = 300) {
  const element = document.createElement('div')
  let scrollHeight = height
  Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => scrollHeight })
  Object.defineProperty(element, 'clientHeight', { configurable: true, value: client })
  element.scrollTo = vi.fn((options?: ScrollToOptions | number) => {
    if (typeof options === 'object' && typeof options.top === 'number') element.scrollTop = Math.min(options.top, scrollHeight - client)
  }) as typeof element.scrollTo
  document.body.append(element)
  return { element, grow: (next: number) => { scrollHeight = next } }
}

function message(id: string, role: 'user' | 'assistant', text = ''): ThreadMessage {
  return { id, role, content: [{ type: 'text', text }], status: role === 'assistant' ? { type: 'running' } : undefined } as unknown as ThreadMessage
}

describe('useChatFollowBottom', () => {
  it('follows the bottom when a message is sent and while the reply grows, if the person is at the bottom', async () => {
    const { element, grow } = scroller(600)
    element.scrollTop = 300
    const ref = { current: element }
    let messages: ThreadMessage[] = [message('u1', 'user'), message('a1', 'assistant', 'hi')]
    const hook = renderHook(({ list, running }) => useChatFollowBottom(ref, list, running), { initialProps: { list: messages, running: false } })
    // Send: a new user message lands below the fold.
    grow(900)
    messages = [...messages, message('u2', 'user')]
    hook.rerender({ list: messages, running: true })
    await waitFor(() => expect(element.scrollTo).toHaveBeenLastCalledWith({ top: 900, behavior: 'auto' }))
    // The reply streams and grows.
    grow(1400)
    messages = [...messages, message('a2', 'assistant', 'a long reply')]
    hook.rerender({ list: messages, running: true })
    await waitFor(() => expect(element.scrollTo).toHaveBeenLastCalledWith({ top: 1400, behavior: 'auto' }))
    element.remove()
  })

  it('keeps following when content grows between a follow scroll and its scroll event', async () => {
    const { element, grow } = scroller(600)
    element.scrollTop = 300
    const ref = { current: element }
    let messages: ThreadMessage[] = [message('u1', 'user'), message('a1', 'assistant', 'hi')]
    const hook = renderHook(({ list }) => useChatFollowBottom(ref, list, true), { initialProps: { list: messages } })
    // The reply grew after the last follow: a scroll event now reads 'not at the bottom' with scrollTop unchanged.
    grow(900)
    element.dispatchEvent(new Event('scroll'))
    messages = [...messages.slice(0, 1), message('a1', 'assistant', 'hi, and more text')]
    hook.rerender({ list: messages })
    await waitFor(() => expect(element.scrollTo).toHaveBeenLastCalledWith({ top: 900, behavior: 'auto' }))
    element.remove()
  })

  it('does not move a person who scrolled up to read', async () => {
    const { element, grow } = scroller(900)
    element.scrollTop = 600
    const ref = { current: element }
    let messages: ThreadMessage[] = [message('u1', 'user'), message('a1', 'assistant', 'hi')]
    const hook = renderHook(({ list }) => useChatFollowBottom(ref, list, true), { initialProps: { list: messages } })
    element.scrollTop = 200
    element.dispatchEvent(new Event('scroll'))
    grow(1400)
    messages = [...messages, message('u2', 'user')]
    hook.rerender({ list: messages })
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
    expect(element.scrollTo).not.toHaveBeenCalled()
    expect(element.scrollTop).toBe(200)
    element.remove()
  })

  it('changes its signature when a message is added or the reply grows, not otherwise', () => {
    const base = [message('u1', 'user'), message('a1', 'assistant', 'hi')]
    const same = chatFollowSignature(base, true)
    expect(chatFollowSignature([...base], true)).toBe(same)
    expect(chatFollowSignature([...base, message('u2', 'user')], true)).not.toBe(same)
    expect(chatFollowSignature([message('u1', 'user'), message('a1', 'assistant', 'hi there')], true)).not.toBe(same)
  })
})
