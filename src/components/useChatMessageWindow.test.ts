import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const readLatestMessages = vi.hoisted(() => vi.fn())
const subscribers = vi.hoisted(() => [] as Array<(page: unknown) => void>)
vi.mock('../services/chatMessageStore', () => ({
  chatMessageStoreFor: () => ({
    readLatestMessages,
    subscribeToChatMessages: (_chatId: string, callback: (page: unknown) => void) => {
      subscribers.push(callback)
      return () => undefined
    },
  }),
}))

import { useChatMessageWindow } from './useChatMessageWindow'

describe('useChatMessageWindow (FR48)', () => {
  it('passes on how many messages of the chat could not be read', async () => {
    readLatestMessages.mockResolvedValue({ messages: [], hasOlder: false, unreadableCount: 2 })
    const { result } = renderHook(() => useChatMessageWindow('chat_260509_120000_0a0a', { root: '/vault' }))

    await waitFor(() => expect(result.current.unreadableCount).toBe(2))
  })

  it('keeps a message that arrived by sync while the initial read was still in flight', async () => {
    const message = (id: string, createdAt: string) => ({ message: { id, role: 'assistant', content: [{ type: 'text', text: id }], createdAt: new Date(createdAt), metadata: { custom: {} }, status: { type: 'complete', reason: 'stop' } } })
    const older = message('msg_00000001', '2026-05-09T13:00:00.000Z')
    const arrived = message('msg_00000002', '2026-05-09T13:05:00.000Z')
    let finishInitialRead: (page: unknown) => void = () => undefined
    readLatestMessages.mockImplementationOnce(() => new Promise((resolve) => { finishInitialRead = resolve }))
    subscribers.length = 0
    const { result } = renderHook(() => useChatMessageWindow('chat_260509_120000_0a0a', { root: '/vault' }))
    await waitFor(() => expect(subscribers).toHaveLength(1))

    // The sync's page lands first; the initial read, begun before the file changed, ends after it.
    act(() => subscribers[0]!({ messages: [arrived], hasOlder: false, unreadableCount: 0 }))
    await act(async () => finishInitialRead({ messages: [older], hasOlder: false, unreadableCount: 0 }))

    await waitFor(() => expect(result.current.messages.map((item) => item.message.id)).toEqual(['msg_00000001', 'msg_00000002']))
  })
})
