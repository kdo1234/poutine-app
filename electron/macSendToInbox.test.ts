import { describe, expect, it, vi } from 'vitest'
import { poutineCommandDefinitions } from '../src/app/commandDefinitions'
import type { PoutineAppCommand } from '../src/platform/appCommandTypes'
import { registerPoutineGlobalShortcuts } from './appGlobalShortcuts'
import {
  accessibilityDeniedMessage, captureMacSelection, markedClipboardMessage, nsPasteboardMarkerTypes, type MacPasteboard, type MacPasteboardSnapshot, type NsPasteboardMarker,
} from './macSelectionCapture'
import { sendSelectionToInbox } from './macSendToInbox'
import { at } from '../src/test/at';

// Send to Inbox end to end in main, with fakes for the Mac (the Accessibility read, Cmd-C and
// the pasteboard): the global shortcut Cmd-Opt-Shift-Space → the selection capture → Quick
// Entry opened with it. What stays manual: docs/technical-guide.md "Mac Quick Entry And Share".

const userClipboard: MacPasteboardSnapshot['items'] = [[{ type: 'public.utf8-plain-text', base64: Buffer.from('my clipboard').toString('base64') }]]

function fakeMac(options: { accessibilityText?: string; copiedText?: string; accessibilityFails?: boolean; trusted?: boolean; clipboardMarker?: NsPasteboardMarker }) {
  const marker = options.clipboardMarker
  let items = marker ? [[...at(userClipboard, 0), { type: nsPasteboardMarkerTypes[marker], base64: '' }]] : structuredClone(userClipboard)
  let changeCount = 1
  const pasteboard: MacPasteboard = {
    snapshot: vi.fn(async () => (marker ? { marked: marker } : { changeCount, items: structuredClone(items) })),
    restore: vi.fn(async (snapshot: MacPasteboardSnapshot) => { items = structuredClone(snapshot.items); changeCount += 1 }),
    state: vi.fn(async () => ({ changeCount, marker: null })),
  }
  const readText = () => {
    const entry = items.flat().find((candidate) => candidate.type === 'public.utf8-plain-text')
    return entry ? Buffer.from(entry.base64, 'base64').toString('utf8') : ''
  }
  const sendCopy = vi.fn(async () => {
    if (options.copiedText === undefined) return
    items = [[{ type: 'public.utf8-plain-text', base64: Buffer.from(options.copiedText).toString('base64') }]]
    changeCount += 1
  })
  const accessibilitySelectedText = vi.fn(async () => {
    if (options.accessibilityFails) throw new Error('osascript: not allowed assistive access')
    return options.accessibilityText ?? ''
  })
  const clipboard = { readText: async () => readText(), readImageDataUrl: async () => undefined }
  const opened: PoutineAppCommand[] = []
  const deps = (platform: NodeJS.Platform = 'darwin') => ({
    platform,
    captureSelection: () => captureMacSelection({ pasteboard, accessibilityTrusted: () => options.trusted ?? true, accessibilitySelectedText, sendCopy, delay: async () => undefined, ...clipboard }),
    clipboard,
    openQuickEntry: (command: PoutineAppCommand) => { opened.push(command) },
  })
  return { deps, opened, sendCopy, pasteboard, clipboardText: readText }
}

describe('Send to Inbox (Mac global shortcut)', () => {
  it('is Cmd-Opt-Shift-Space, registered system-wide on darwin and Windows, and runs the capture', async () => {
    const accelerator = poutineCommandDefinitions.find((command) => command.id === 'inbox.captureSelection')?.accelerator
    expect(accelerator).toBe('CommandOrControl+Alt+Shift+Space')
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      const register = vi.fn((_keys: string, _callback: () => void) => true)
      const sendToInbox = vi.fn()
      const registers = platform === 'darwin' || platform === 'win32' || platform === 'linux'
      registerPoutineGlobalShortcuts({ platform, commands: poutineCommandDefinitions, register, quickEntry: vi.fn(), sendToInbox })
      const callback = register.mock.calls.find(([keys]) => keys === accelerator)?.[1]
      expect(Boolean(callback), platform).toBe(registers)
      callback?.()
      expect(sendToInbox).toHaveBeenCalledTimes(registers ? 1 : 0)
    }
  })

  it('the Accessibility selection opens Quick Entry with it; no Cmd-C, the clipboard untouched', async () => {
    const mac = fakeMac({ accessibilityText: '  Selected in Safari  ' })
    await expect(sendSelectionToInbox(mac.deps())).resolves.toBeUndefined()
    expect(mac.opened).toEqual([expect.objectContaining({ id: 'quickEntry.open', text: 'Selected in Safari', source: 'mac-selection' })])
    expect(mac.sendCopy).not.toHaveBeenCalled()
    expect(mac.pasteboard.snapshot).not.toHaveBeenCalled()
    expect(mac.clipboardText()).toBe('my clipboard')
  })

  it('falls back to Cmd-C when Accessibility answers nothing (or fails), sends the copy and gives the clipboard back', async () => {
    for (const options of [{ copiedText: 'Copied from Mail' }, { copiedText: 'Copied from Mail', accessibilityFails: true }]) {
      const mac = fakeMac(options)
      await expect(sendSelectionToInbox(mac.deps())).resolves.toBeUndefined()
      expect(mac.opened).toEqual([expect.objectContaining({ text: 'Copied from Mail', source: 'mac-selection' })])
      expect(mac.sendCopy).toHaveBeenCalledTimes(1)
      expect(mac.clipboardText()).toBe('my clipboard')
    }
  })

  it('no selection anywhere: nothing opens, the user is told, and their clipboard is never sent', async () => {
    const mac = fakeMac({})
    await expect(sendSelectionToInbox(mac.deps())).rejects.toThrow('No selected text or image was available to send to Inbox.')
    expect(mac.opened).toEqual([])
    expect(mac.clipboardText()).toBe('my clipboard')
  })

  it('without Accessibility the user is told how to turn it on; no keystroke is sent (IN14)', async () => {
    const mac = fakeMac({ trusted: false, copiedText: 'Selected in Chrome' })
    await expect(sendSelectionToInbox(mac.deps())).rejects.toThrow(accessibilityDeniedMessage)
    expect(mac.sendCopy).not.toHaveBeenCalled()
    expect(mac.opened).toEqual([])
  })

  it('a password manager\'s clipboard (ConcealedType, TransientType) is left alone; the user is told to use Share > Poutine (SM7)', async () => {
    for (const clipboardMarker of ['concealed', 'transient'] as const) {
      const mac = fakeMac({ clipboardMarker, copiedText: 'Selected in Chrome' })
      await expect(sendSelectionToInbox(mac.deps())).rejects.toThrow(markedClipboardMessage)
      expect(mac.sendCopy).not.toHaveBeenCalled()
      expect(mac.pasteboard.restore).not.toHaveBeenCalled()
      expect(mac.opened).toEqual([])
    }
  })

  it('captures nothing off the Mac', async () => {
    const mac = fakeMac({ accessibilityText: 'x' })
    await expect(sendSelectionToInbox(mac.deps('win32'))).rejects.toThrow('Send to Inbox is available on the Mac.')
    expect(mac.opened).toEqual([])
  })
})
