import { describe, expect, it } from 'vitest'
import { ChatAttachmentAdapter, type ChatAttachmentSink } from './chatAttachmentAdapter'
import { chatAttachmentRefOf } from '../services/chatAttachmentRef'

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

describe('ChatAttachmentAdapter', () => {
  it('lets every file reach add, so a refusal carries its reason', async () => {
    const adapter = new ChatAttachmentAdapter()
    expect(adapter.accept).toBe('*')
    await expect(adapter.add({ file: new File(['old'], 'Budget.xls') })).rejects.toThrow('“Budget.xls” is an old Office format. Save it as .xlsx and attach it again.')
  })

  it('stores a sent file as a source linked to its chat and sends only its id (F6)', async () => {
    const stored: Array<{ name: string; chatId: string; bytes: number }> = []
    const sink: ChatAttachmentSink = {
      chatId: () => Promise.resolve('chat_1'),
      store: async (file, name, chatId) => {
        stored.push({ name, chatId, bytes: file.size })
        return { sourceId: `source_${name.replace('.', '_')}`, fileName: name, mimeType: file.type, byteSize: file.size }
      },
    }
    const adapter = new ChatAttachmentAdapter(() => 0, sink)
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 0])
    const image = await adapter.add({ file: new File([jpeg], 'photo.png', { type: 'image/png' }) })
    expect(image).toMatchObject({ type: 'image', contentType: 'image/jpeg', name: 'photo.png' })
    const sent = await adapter.send(image)
    const ref = { sourceId: 'source_photo_png', fileName: 'photo.png', mimeType: 'image/png', byteSize: 12, kind: 'image' }
    expect(sent.content).toEqual([{ type: 'data', name: 'poutine-source', data: ref }])
    expect(sent.id).toBe('source_photo_png')
    expect(JSON.stringify(sent.content)).not.toContain('base64')
    expect(stored).toEqual([{ name: 'photo.png', chatId: 'chat_1', bytes: 12 }])

    const notes = await adapter.add({ file: new File(['# Plan\n'], 'plan.md', { type: '' }) })
    expect(notes).toMatchObject({ type: 'document', contentType: 'text/markdown', name: 'plan.md' })
    expect(chatAttachmentRefOf(await adapter.send(notes))).toMatchObject({ kind: 'document', fileName: 'plan.md' })
    expect(stored).toHaveLength(2)
  })

  it('refuses a send with no vault', async () => {
    const bare = new ChatAttachmentAdapter()
    await expect(bare.send(await bare.add({ file: new File([png], 'a.png') }))).rejects.toThrow('no vault is open')
  })

  it('refuses the eleventh attachment, counting the files of one drop that are still being read', async () => {
    const full = new ChatAttachmentAdapter(() => 10)
    await expect(full.add({ file: new File(['a'], 'a.txt') })).rejects.toThrow('A message takes at most 10 attachments.')
    const adapter = new ChatAttachmentAdapter(() => 0)
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, index) => adapter.add({ file: new File(['a'], `f${index}.txt`) })))
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(10)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(2)
  })
})
