/**
 * The saves of chat messages still on their way, by message id (A6). assistant-ui starts the model call without waiting for
 * the history adapter's append, so a user message whose save failed was still sent to a paid model and then missing from the
 * file. The chat's model call asks here first.
 */
const saves = new Map<string, Promise<void>>()

export class ChatMessageNotSavedError extends Error {
  override readonly name = 'ChatMessageNotSavedError'
  constructor(cause: unknown) {
    super('Your message could not be saved, so it was not sent. Check the vault folder, then send it again.', { cause })
  }
}

/** Records the save of `messageId`; a successful one is forgotten when it ends, a failed one stays until a model call has seen it. */
export function trackChatMessageSave(messageId: string, save: Promise<unknown>): void {
  const tracked = (async () => { await save })()
  saves.set(messageId, tracked)
  void (async () => {
    const [outcome] = await Promise.allSettled([tracked])
    if (outcome.status === 'fulfilled' && saves.get(messageId) === tracked) saves.delete(messageId)
  })()
}

/** Waits for the save of `messageId` (nothing recorded: nothing to wait for); throws `ChatMessageNotSavedError` when it failed. */
export async function assertChatMessageSaved(messageId: string): Promise<void> {
  const tracked = saves.get(messageId)
  if (!tracked) return
  try {
    await tracked
  } catch (error) {
    saves.delete(messageId)
    throw new ChatMessageNotSavedError(error)
  }
}
