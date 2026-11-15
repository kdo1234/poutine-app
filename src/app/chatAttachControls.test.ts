import { describe, expect, it, vi } from 'vitest'
import { chatAttachMenuEntries, chatContextWithReference, longPasteOffer, longPasteOfferChars, textWithoutPaste, maxChatAttachments, attachSourceToComposer, dragCarriesFiles, maxRejectedAttachmentChips, withRejectedChip, withoutRejectedChip } from './chatAttachControls'
import { at } from '../test/at';
import type { ThreadUserMessagePart } from '@assistant-ui/react'
import { createBlankSourceRecord } from '../domain/sourceCreation'
import { chatAttachmentRefOf } from '../services/chatAttachmentRef'

describe('rejected attachment chips', () => {
  it('keeps one chip per reason, the last few, and drops a dismissed one', () => {
    let chips = withRejectedChip([], 'too big')
    chips = withRejectedChip(chips, 'too big')
    expect(chips).toHaveLength(1)
    for (let i = 0; i < maxRejectedAttachmentChips + 3; i += 1) chips = withRejectedChip(chips, `reason ${i}`)
    expect(chips).toHaveLength(maxRejectedAttachmentChips)
    expect(chips.at(-1)?.reason).toBe(`reason ${maxRejectedAttachmentChips + 2}`)
    expect(withoutRejectedChip(chips, at(chips, 0).id)).toHaveLength(maxRejectedAttachmentChips - 1)
  })
})

describe('chat attach menu', () => {
  const handlers = { files: vi.fn(), photo: vi.fn(), vault: vi.fn(), removeAll: vi.fn() }
  it('lists files, photo, vault, and Remove All only when something is attached', () => {
    const empty = chatAttachMenuEntries(0, '⇧⌘A', handlers)
    expect(empty.map((entry) => entry.label)).toEqual(['Attach Files…', 'Attach Photo…', 'Attach from Vault…', 'Remove All'])
    expect(at(empty, 0).shortcut).toBe('⇧⌘A')
    expect(at(empty, 3).disabledReason).toBeTruthy()
    expect(at(chatAttachMenuEntries(2, undefined, handlers), 3).disabledReason).toBeUndefined()
  })
})

describe('chat attach menu camera entry', () => {
  const handlers = { files: vi.fn(), photo: vi.fn(), vault: vi.fn(), removeAll: vi.fn() }
  it('lists Take Photo… before the vault entry only where there is a camera, and it runs the camera handler', () => {
    const takePhoto = vi.fn()
    const entries = chatAttachMenuEntries(0, undefined, { ...handlers, takePhoto })
    expect(entries.map((entry) => entry.label)).toEqual(['Attach Files…', 'Attach Photo…', 'Take Photo…', 'Attach from Vault…', 'Remove All'])
    entries.find((entry) => entry.label === 'Take Photo…')?.onSelect?.()
    expect(takePhoto).toHaveBeenCalledTimes(1)
  })
})

describe('dragCarriesFiles', () => {
  it('is true only for a file drag, not dragged text', () => {
    expect(dragCarriesFiles(['Files'])).toBe(true)
    expect(dragCarriesFiles(['text/plain'])).toBe(false)
    expect(dragCarriesFiles(undefined)).toBe(false)
  })
})

describe('long paste offer', () => {
  it('offers only a paste over the threshold, and taking it removes just the pasted run', () => {
    expect(longPasteOffer('x'.repeat(longPasteOfferChars))).toBeNull()
    const offer = longPasteOffer('y'.repeat(longPasteOfferChars + 1))
    expect(offer).not.toBeNull()
    expect(textWithoutPaste(`before ${offer?.text} after`, offer!)).toBe('before  after')
    expect(textWithoutPaste('typed on', offer!)).toBe('typed on')
  })
})

describe('vault references', () => {
  it('adds a note or source to the chat context by id, keeping the rest', () => {
    const context = { projectId: 'p1' }
    expect(chatContextWithReference(context, { kind: 'note', id: 'n1', title: 'N', exists: true })).toMatchObject({ projectId: 'p1', noteId: 'n1' })
    expect(chatContextWithReference(undefined, { kind: 'source', id: 's1', title: 'S', exists: true })).toMatchObject({ sourceId: 's1' })
  })
  it('limits a message to ten attachments', () => {
    expect(maxChatAttachments).toBe(10)
  })
})

describe('attachSourceToComposer', () => {
  const scan = { ...createBlankSourceRecord({ id: 'source_scan0000001' }), name: 'Receipt', mediaType: 'image' as const, assetPath: '', byteSize: 900, pages: [
    { id: 'pg_aaaaaaaaaa', width: 1, height: 1, ocrStatus: 'done' as const },
    { id: 'pg_bbbbbbbbbb', width: 1, height: 1, ocrStatus: 'done' as const },
  ] }

  it('adds one chip that names the existing source by id and page 1, whatever its page count', () => {
    const added: { id: string; name: string; content: ThreadUserMessagePart[] }[] = []
    expect(attachSourceToComposer({ attachedIds: [], add: (attachment) => added.push(attachment) }, scan)).toBeNull()
    expect(added).toHaveLength(1)
    expect(added[0]).toMatchObject({ id: scan.id, name: 'Receipt' })
    expect(chatAttachmentRefOf(added[0] ?? {})).toEqual({ sourceId: scan.id, fileName: 'pg_aaaaaaaaaa.jpg', mimeType: 'image/jpeg', byteSize: 900, kind: 'image' })
  })

  it.each([
    ['a source already attached', { attachedIds: ['source_scan0000001'] }, scan, 'is already attached'],
    ['a full composer', { attachedIds: Array.from({ length: maxChatAttachments }, (_, i) => `a${i}`) }, scan, 'at most'],
    ['a source with no pages', { attachedIds: [] as string[] }, { ...scan, pages: [] }, 'no pages'],
    ['a source that is not an image', { attachedIds: [] as string[] }, { ...scan, mediaType: 'pdf' as const }, 'no pages'],
  ])('refuses %s and adds nothing', (_name, target, source, reason) => {
    const add = vi.fn()
    expect(attachSourceToComposer({ ...target, add }, source)).toContain(reason)
    expect(add).not.toHaveBeenCalled()
  })
})
