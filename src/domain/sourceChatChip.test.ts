import { describe, expect, it } from 'vitest'
import { chatToolTextCap } from './chatToolDefinitions'
import {
  referenceIsSource,
  sourceChipBody,
  sourceChipPromptText,
  sourceChipRefusedReason,
  sourceChipSnapshot,
  sourceChipUse,
  sourceChipViewOnlyReason,
  sourceTextNotReady,
  type SourceChipSource,
} from './sourceChatChip'

function source(patch: SourceChipSource): SourceChipSource {
  return { originalFileName: '', assetPath: '', mimeType: '', ...patch }
}

describe('source chat chip', () => {
  it('names a vault pick that is a source', () => {
    expect(referenceIsSource('source')).toBe(true)
    expect(referenceIsSource('note')).toBe(false)
  })

  it('uses every source that has text, and keeps chat image types as image chips', () => {
    const text = [
      source({ mediaType: 'pdf', originalFileName: 'guide.pdf' }),
      source({ mediaType: 'office', originalFileName: 'notes.docx' }),
      source({ mediaType: 'office', originalFileName: 'sheet.xlsx' }),
      source({ mediaType: 'office', originalFileName: 'deck.pptx' }),
      source({ mediaType: 'office', originalFileName: 'table.csv' }),
      source({ mediaType: 'email', originalFileName: 'letter.eml' }),
      source({ mediaType: 'email', originalFileName: 'letter.msg' }),
      source({ mediaType: 'text', originalFileName: 'plain.txt' }),
      source({ mediaType: 'text', originalFileName: 'page.md' }),
      source({ mediaType: 'web', originalFileName: '' }),
    ]
    expect(text.map((record) => sourceChipUse(record).use)).toEqual(text.map(() => 'text'))
    expect(sourceChipUse(source({ mediaType: 'image', originalFileName: 'shot.png' })).use).toBe('image')
    expect(sourceChipUse(source({ mediaType: 'image', originalFileName: 'shot.jpg' })).use).toBe('image')
    expect(sourceChipUse(source({ mediaType: 'image', originalFileName: 'shot.jpeg' })).use).toBe('image')
    expect(sourceChipUse(source({ mediaType: 'image', originalFileName: 'shot.gif' })).use).toBe('image')
    expect(sourceChipUse(source({ mediaType: 'image', originalFileName: 'shot.webp' })).use).toBe('image')
    expect(sourceChipUse(source({ mediaType: 'image', originalFileName: 'photo', mimeType: 'image/png' })).use).toBe('image')
  })

  it('leaves view-only images and refused files off the chip', () => {
    for (const name of ['pic.heic', 'pic.heif', 'pic.tif', 'pic.tiff', 'pic.avif', 'pic.bmp', 'pic.svg']) {
      expect(sourceChipUse(source({ mediaType: 'image', originalFileName: name }))).toEqual({ use: 'view-only', reason: sourceChipViewOnlyReason })
    }
    expect(sourceChipUse(source({ mediaType: 'image', originalFileName: 'scan', mimeType: 'image/tiff' })).use).toBe('view-only')
    for (const name of ['old.doc', 'old.xls', 'old.ppt', 'clip.mp4', 'clip.mov', 'song.mp3', 'song.wav', 'pack.zip']) {
      expect(sourceChipUse(source({ mediaType: 'text', originalFileName: name }))).toEqual({ use: 'refused', reason: sourceChipRefusedReason })
    }
    expect(sourceChipUse(source({ mediaType: 'office', originalFileName: 'old.doc', mimeType: 'application/msword' })).use).toBe('refused')
    expect(sourceChipUse(source({ mediaType: 'text', mimeType: 'video/mp4' })).use).toBe('refused')
  })

  it('says the text is not ready until extraction writes, and then carries the failure reason', () => {
    expect(sourceChipBody({})).toEqual({ body: sourceTextNotReady, note: sourceTextNotReady })
    expect(sourceTextNotReady).toBe('The text is not ready.')
    const reason = 'No text layer (scanned PDF).'
    expect(sourceChipBody({ extractionStatus: 'failed', extractionReason: reason })).toEqual({ body: reason, note: reason })
    expect(sourceChipBody({ extractionStatus: 'extracted' })).toEqual({ body: '', note: '' })
    expect(sourceChipBody({ extractionStatus: 'unavailable' })).toEqual({ body: '', note: '' })
  })

  it('inserts the stored text whole, preferring the sidecar over the record prefix', () => {
    // Longer than the 8-chunk search window (10600) and the chat-tool cap. The chip does not import either.
    const text = 'q'.repeat(20_000)
    expect(text.length).toBeGreaterThan(chatToolTextCap)
    expect(sourceChipBody({ readableText: text, extractionStatus: 'extracted' })).toEqual({ body: text, note: '' })
    const full = `${text} sidecar`
    const reason = 'Showing the first 12 characters. The rest is stored beside the source.'
    expect(sourceChipBody({
      readableText: text.slice(0, 12),
      fullText: full,
      extractionStatus: 'partial',
      extractionReason: reason,
    })).toEqual({ body: full, note: '' })
    expect(sourceChipBody({
      readableText: 'clipped page',
      extractionStatus: 'unavailable',
      extractionReason: 'Web text comes from the page clip.',
    })).toEqual({ body: 'clipped page', note: '' })
    expect(sourceChipBody({
      readableText: text.slice(0, 12),
      extractionStatus: 'partial',
      extractionReason: reason,
    }).body).toBe(text.slice(0, 12))
  })

  it('freezes the prompt at attach time', () => {
    const body = sourceChipBody({ readableText: 'Chapter one', extractionStatus: 'extracted' })
    const first = sourceChipSnapshot({ sourceId: 'source_1', title: 'Guide\n2', body: body.body, note: body.note })
    const again = sourceChipSnapshot({ sourceId: 'source_1', title: 'Guide\n2', body: body.body, note: body.note })
    expect(again).toEqual(first)
    expect(first.prompt).toBe(sourceChipPromptText('Guide\n2', 'Chapter one'))
    expect(first.prompt).toBe('Source “Guide 2”:\nChapter one')
    expect(first.note).toBe('')
    const waiting = sourceChipSnapshot({ sourceId: 'source_1', title: 'Guide', ...sourceChipBody({}) })
    expect(waiting.prompt).toBe(`Source “Guide”:\n${sourceTextNotReady}`)
    expect(waiting.note).toBe(sourceTextNotReady)
  })
})

describe('From chat (D1)', () => {
  it('labels a chat source with its chat title, and without a title just "From chat"', async () => {
    const { sourceFromChatLabel } = await import('./sourceChatChip')
    expect(sourceFromChatLabel('Trip plan')).toBe('From chat ▸ Trip plan')
    expect(sourceFromChatLabel('  ')).toBe('From chat')
    expect(sourceFromChatLabel(undefined)).toBe('From chat')
  })

  it('Keep as Source drops chatId and nothing else', async () => {
    const { sourceKeptFromChat } = await import('./sourceChatChip')
    expect(sourceKeptFromChat({ id: 'source_1', name: 'Photo', chatId: 'chat_1' })).toEqual({ id: 'source_1', name: 'Photo' })
  })
})
