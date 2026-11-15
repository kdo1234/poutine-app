import { describe, expect, it } from 'vitest'
import { chatSearchBodyFromVaultMessages } from './chatSearch'

describe('chat search', () => {
  it('builds vault chat search text from message content only', () => {
    const body = chatSearchBodyFromVaultMessages([{
      content: 'First message',
      createdAt: '2026-05-09T19:30:00.000Z',
      parent_message_id: 'msg_parent123',
      path: '/vault/chat/chat_260509_193000_0a0a.json',
    }, {
      content: [{ type: 'text', text: 'Second message' }, { type: 'image', image: 'ignored' }],
      model_response: { content: 'metadata should not be indexed' },
    }])

    expect(body).toBe('First message Second message')
  })
})
