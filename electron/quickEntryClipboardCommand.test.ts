import { describe, expect, it, vi } from 'vitest'
import { electronClipboardReaders, quickEntryCommandFromClipboardReaders } from './quickEntryClipboardCommand'
import { maxSourceBytes } from '../src/domain/limits'

function readers(text = '', imageDataUrl?: string) {
  return {
    readText: vi.fn(async () => text),
    readImageDataUrl: vi.fn(async () => imageDataUrl),
  }
}

describe('quickEntryCommandFromClipboardReaders', () => {
  it('opens mac-clipboard Quick Entry for clipboard text', async () => {
    expect(await quickEntryCommandFromClipboardReaders(readers('Clipboard note'))).toEqual({
      text: 'Clipboard note',
      imageDataUrl: undefined,
      suggestedKind: 'note',
      source: 'mac-clipboard',
    })
  })

  it('opens image clipboard content as a note', async () => {
    expect(await quickEntryCommandFromClipboardReaders(readers('', 'data:image/png;base64,YWJj'))).toEqual({
      text: undefined,
      imageDataUrl: 'data:image/png;base64,YWJj',
      suggestedKind: 'note',
      source: 'mac-clipboard',
    })
  })

  it('opens text plus image clipboard content as a note', async () => {
    expect(await quickEntryCommandFromClipboardReaders(readers('Call Sam', 'data:image/png;base64,YWJj'))).toEqual({
      text: 'Call Sam',
      imageDataUrl: 'data:image/png;base64,YWJj',
      suggestedKind: 'note',
      source: 'mac-clipboard',
    })
  })

  it('leaves empty clipboard commands unlabeled so the renderer opens manual Quick Entry', async () => {
    expect(await quickEntryCommandFromClipboardReaders(readers())).toEqual({})
  })

  it('does not read clipboard contents when the command already has payload input', async () => {
    const clipboard = readers('Clipboard note', 'data:image/png;base64,YWJj')

    expect(await quickEntryCommandFromClipboardReaders(clipboard, {
      text: 'Selected one\nSelected two',
      source: 'mac-selection',
    })).toEqual({
      text: 'Selected one\nSelected two',
      imageDataUrl: undefined,
      suggestedKind: 'task',
      source: 'mac-selection',
    })
    expect(clipboard.readText).not.toHaveBeenCalled()
    expect(clipboard.readImageDataUrl).not.toHaveBeenCalled()
  })
})

describe('electronClipboardReaders (Electron 44 promise clipboard)', () => {
  const item = (types: string[], blobs: Record<string, unknown>) => ({ types, getType: vi.fn(async (type: string) => blobs[type]) })

  it('reads the text and turns the first image item into a PNG data URL', async () => {
    const png = vi.fn((bytes: Buffer) => `data:image/png;base64,${bytes.toString('base64')}`)
    const readers = electronClipboardReaders({
      readText: async () => 'Clipboard note',
      read: async () => [item(['text/plain'], {}), item(['text/html', 'image/tiff'], { 'image/tiff': new Blob(['abc']) })],
    }, png)
    expect(await readers.readText()).toBe('Clipboard note')
    expect(await readers.readImageDataUrl()).toBe('data:image/png;base64,YWJj')
    expect(png).toHaveBeenCalledTimes(1)
  })

  it('refuses an image over the per-file cap without reading it, with the words the user reads', async () => {
    const huge = Object.defineProperty(new Blob(['abc']), 'size', { value: maxSourceBytes + 1 })
    const arrayBuffer = vi.spyOn(huge, 'arrayBuffer')
    const png = vi.fn(() => 'unused')
    const readers = electronClipboardReaders({ readText: async () => '', read: async () => [item(['image/png'], { 'image/png': huge })] }, png)
    await expect(readers.readImageDataUrl()).rejects.toThrow("files over 50 MB can't be saved as a source.")
    expect(arrayBuffer).not.toHaveBeenCalled()
    expect(png).not.toHaveBeenCalled()
  })

  it('has no image when no item carries one', async () => {
    const readers = electronClipboardReaders({ readText: async () => '', read: async () => [item(['text/plain'], {})] }, () => 'unused')
    expect(await readers.readImageDataUrl()).toBeUndefined()
  })
})
