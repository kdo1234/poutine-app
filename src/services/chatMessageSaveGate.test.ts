import { describe, expect, it } from 'vitest'
import { assertChatMessageSaved, ChatMessageNotSavedError, trackChatMessageSave } from './chatMessageSaveGate'

describe('the chat message save gate (A6)', () => {
  it('has nothing to wait for when no save was recorded', async () => {
    await expect(assertChatMessageSaved('msg_none0001')).resolves.toBeUndefined()
  })

  it('waits for a save still in flight', async () => {
    let finish: () => void = () => undefined
    trackChatMessageSave('msg_wait0001', new Promise<void>((resolve) => { finish = resolve }))
    let done = false
    const waiting = assertChatMessageSaved('msg_wait0001').then(() => { done = true })
    await Promise.resolve()
    expect(done).toBe(false)
    finish()
    await waiting
    expect(done).toBe(true)
  })

  it('throws the user-facing error when the save failed, once, and keeps the cause', async () => {
    const cause = new Error('disk full')
    trackChatMessageSave('msg_fail0001', Promise.reject(cause))
    await expect(assertChatMessageSaved('msg_fail0001')).rejects.toMatchObject({ name: 'ChatMessageNotSavedError', cause })
    await expect(assertChatMessageSaved('msg_fail0001')).resolves.toBeUndefined()
    expect(new ChatMessageNotSavedError(cause).message).toContain('could not be saved')
  })
})
