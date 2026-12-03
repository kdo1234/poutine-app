import { expect, it } from 'vitest'
import { emptyLinuxClipboardMessage, sendLinuxClipboardToInbox } from './sendToInbox'

it('opens nothing when the clipboard is empty', async () => {
  const opened: string[] = []
  await expect(sendLinuxClipboardToInbox({
    clipboard: { readText: async () => '', readImageDataUrl: async () => undefined },
    openQuickEntry: () => { opened.push('open') },
  })).rejects.toThrow(emptyLinuxClipboardMessage)
  expect(opened).toEqual([])
})
