import { describe, expect, it, vi } from 'vitest'
import type { PoutineAppCommand } from '../../src/platform/appCommandTypes'
import type { MacSelection } from '../macSelectionCapture'
import { sendToInboxFor } from './sendToInbox'
import { emptyWindowsClipboardMessage } from './win32/sendToInbox'
import { emptyLinuxClipboardMessage } from './linux/sendToInbox'

function wiring(platform: NodeJS.Platform, text = 'clipboard text') {
  const opened: PoutineAppCommand[] = []
  const captureSelection = vi.fn(async (): Promise<MacSelection | null> => ({ text: 'selected in front', via: 'accessibility' }))
  return {
    opened,
    captureSelection,
    run: () => sendToInboxFor({
      platform,
      captureSelection,
      clipboard: { readText: async () => text, readImageDataUrl: async () => undefined },
      openQuickEntry: (command) => { opened.push(command) },
    }),
  }
}

describe('sendToInboxFor (APP-3, PORT-1)', () => {
  it('on Windows reads the clipboard and does not capture a selection', async () => {
    const inbox = wiring('win32')
    await expect(inbox.run()).resolves.toBeUndefined()
    expect(inbox.captureSelection).not.toHaveBeenCalled()
    expect(inbox.opened).toEqual([expect.objectContaining({ text: 'clipboard text', source: 'windows-clipboard' })])
  })

  it('on Windows an empty clipboard opens nothing', async () => {
    const inbox = wiring('win32', '  ')
    await expect(inbox.run()).rejects.toThrow(emptyWindowsClipboardMessage)
    expect(inbox.captureSelection).not.toHaveBeenCalled()
    expect(inbox.opened).toEqual([])
  })

  it('on the Mac still captures the selection', async () => {
    const inbox = wiring('darwin')
    await expect(inbox.run()).resolves.toBeUndefined()
    expect(inbox.captureSelection).toHaveBeenCalledTimes(1)
    expect(inbox.opened).toEqual([expect.objectContaining({ text: 'selected in front', source: 'mac-selection' })])
  })

  it('on Linux reads the clipboard and does not capture a selection', async () => {
    const inbox = wiring('linux')
    await expect(inbox.run()).resolves.toBeUndefined()
    expect(inbox.captureSelection).not.toHaveBeenCalled()
    expect(inbox.opened).toEqual([expect.objectContaining({ text: 'clipboard text', source: 'linux-clipboard' })])
  })

  it('on Linux an empty clipboard opens nothing', async () => {
    const inbox = wiring('linux', '  ')
    await expect(inbox.run()).rejects.toThrow(emptyLinuxClipboardMessage)
    expect(inbox.captureSelection).not.toHaveBeenCalled()
    expect(inbox.opened).toEqual([])
  })
})
