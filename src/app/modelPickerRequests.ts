/**
 * "Choose Model…": asks one chat's model pill to take focus and open its list. Each mounted pill registers
 * under its chat id, so a request names the chat it is for: the failed reply's chat, or the focused chat
 * for the palette and the menu. A chat with no pill on screen has no target and the caller says so.
 */
type Target = { chatId: string; open: () => void }

const targets: Target[] = []

/** Whether the chat's model pill was there to take the request. */
export function requestModelPicker(chatId: string): boolean {
  const target = targets.find((item) => item.chatId === chatId)
  target?.open()
  return Boolean(target)
}

export function subscribeModelPickerRequests(target: Target): () => void {
  targets.push(target)
  return () => {
    const index = targets.indexOf(target)
    if (index >= 0) targets.splice(index, 1)
  }
}
