import { describe, expect, it } from 'vitest'
import type { PoutineAppCommand } from '../../../src/platform/appCommandTypes'
import type { QuickEntryClipboardReaders } from '../../quickEntryClipboardCommand'
import { emptyWindowsClipboardMessage, sendWindowsClipboardToInbox } from './sendToInbox'

function capture(text = '', imageDataUrl?: string, readImage: QuickEntryClipboardReaders['readImageDataUrl'] = async () => imageDataUrl) {
  const opened: PoutineAppCommand[] = []
  const clipboard: QuickEntryClipboardReaders = {
    readText: async () => text,
    readImageDataUrl: readImage,
  }
  return {
    opened,
    run: () => sendWindowsClipboardToInbox({
      clipboard,
      openQuickEntry: (command) => { opened.push(command) },
    }),
  }
}

describe('Windows Send to Inbox (APP-3, PORT-1)', () => {
  it('opens Quick Entry with the clipboard text', async () => {
    const inbox = capture('  Clipboard note  ')
    await expect(inbox.run()).resolves.toBeUndefined()
    expect(inbox.opened).toEqual([expect.objectContaining({
      id: 'quickEntry.open',
      text: 'Clipboard note',
      source: 'windows-clipboard',
      suggestedKind: 'note',
    })])
  })

  it('opens Quick Entry with a clipboard image', async () => {
    const inbox = capture('', 'data:image/png;base64,YWJj')
    await expect(inbox.run()).resolves.toBeUndefined()
    expect(inbox.opened).toEqual([expect.objectContaining({
      id: 'quickEntry.open',
      imageDataUrl: 'data:image/png;base64,YWJj',
      source: 'windows-clipboard',
      suggestedKind: 'note',
    })])
  })

  it('keeps clipboard text and image together', async () => {
    const inbox = capture('Call Sam', 'data:image/png;base64,YWJj')
    await expect(inbox.run()).resolves.toBeUndefined()
    expect(inbox.opened).toEqual([expect.objectContaining({
      text: 'Call Sam',
      imageDataUrl: 'data:image/png;base64,YWJj',
      source: 'windows-clipboard',
    })])
  })

  it('an empty clipboard opens nothing', async () => {
    for (const text of ['', '   \n\t  ']) {
      const inbox = capture(text)
      await expect(inbox.run()).rejects.toThrow(emptyWindowsClipboardMessage)
      expect(inbox.opened).toEqual([])
    }
  })

  it('an image the clipboard reader refuses does not open Quick Entry', async () => {
    const inbox = capture('note', undefined, async () => {
      throw new Error("files over 50 MB can't be saved as a source.")
    })
    await expect(inbox.run()).rejects.toThrow(/50 MB/u)
    expect(inbox.opened).toEqual([])
  })
})
