import { describe, expect, it, vi } from 'vitest'
import type { ChatMessage } from '../domain/types'
import { composerImagesWithoutText, confirmEmptyImageText, createRecognizedTextCache, resolveChatAttachments, type ChatAttachmentPage, type ChatAttachmentResolverDeps } from './chatAttachmentResolver'
import { maxChatAttachments } from './chatAttachControls'
import { imageInputNote, modelImageInput } from '../services/modelImageInput'

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])

function message(attachments: ChatMessage['attachments']): ChatMessage {
  return { id: 'm1', role: 'user', content: 'look', createdAt: '2026-11-01T00:00:00.000Z', attachments }
}

const image = { sourceId: 'source_img', fileName: 'chart.png', name: 'chart.png', type: 'image', contentType: 'image/png' }
const notes = { sourceId: 'source_doc', fileName: 'plan.md', name: 'plan.md', type: 'document', contentType: 'text/markdown' }

function deps(patch: Partial<ChatAttachmentResolverDeps>): ChatAttachmentResolverDeps {
  return {
    read: (attachment) => Promise.resolve(attachment.sourceId === 'source_doc' ? new TextEncoder().encode('# Plan') : attachment.sourceId === 'source_img' ? png : null),
    imageInput: () => Promise.resolve({ image: 'native', known: true }),
    ...patch,
  }
}

describe('resolveChatAttachments (slice B, D11)', () => {
  it.each([
    ['a model that sees images gets the pixels and no OCR text', deps({}), { image: 'data:image/png;base64,iVBORw==' }],
    ['a text-only model gets the text Apple Vision reads', deps({ imageInput: () => Promise.resolve({ image: 'text', known: true }), recognizeText: () => Promise.resolve(' Q3 revenue \n') }), { text: '<attachment name="chart.png" kind="image" ocr="apple-vision">\nQ3 revenue\n</attachment>' }],
    ['an image with no readable text says so', deps({ imageInput: () => Promise.resolve({ image: 'text', known: true }), recognizeText: () => Promise.resolve('') }), { text: '[Image “chart.png”: no readable text; this model can\'t see images]' }],
    ['a device with no text recognition says so', deps({ imageInput: () => Promise.resolve({ image: 'text', known: false }) }), { text: '[Image “chart.png”: this model can\'t see images, and text recognition is unavailable on this device]' }],
  ])('%s', async (_name, resolverDeps, expected) => {
    const [resolved] = await resolveChatAttachments([message([image])], resolverDeps)
    expect(resolved?.attachments?.[0]).toEqual({ ...image, ...expected })
  })

  it('sends a document as its text and names a file gone from the vault', async () => {
    const gone = { ...notes, sourceId: 'source_gone', name: 'gone.csv' }
    const [resolved] = await resolveChatAttachments([message([notes, gone])], deps({}))
    expect(resolved?.attachments?.map((attachment) => attachment.text)).toEqual(['<attachment name="plan.md">\n# Plan\n</attachment>', '[Attachment “gone.csv” is missing from the vault]'])
  })

  it('sends the extracted text of a source instead of re-reading its file, and reads the file while there is none', async () => {
    const read = vi.fn(deps({}).read)
    const pdf = { ...notes, sourceId: 'source_pdf', fileName: 'a.pdf', name: 'a.pdf', contentType: 'application/pdf' }
    const readText = vi.fn(async (id: string) => (id === 'source_pdf' ? 'pdf words' : null))
    const [resolved] = await resolveChatAttachments([message([pdf, notes])], deps({ read, readText }))
    expect(resolved?.attachments?.map((attachment) => attachment.text)).toEqual(['<attachment name="a.pdf">\npdf words\n</attachment>', '<attachment name="plan.md">\n# Plan\n</attachment>'])
    expect(read.mock.calls.map(([ref]) => ref.sourceId)).toEqual(['source_doc'])
  })

  it('recognizes an image once per attachment and again when the file changed', async () => {
    const recognizeText = vi.fn((bytes: Uint8Array) => Promise.resolve(`text ${bytes.length}`))
    let file = png
    const cached = deps({ imageInput: () => Promise.resolve({ image: 'text', known: true }), recognizeText, recognized: createRecognizedTextCache(), read: () => Promise.resolve(file) })
    await resolveChatAttachments([message([image])], cached)
    const [second] = await resolveChatAttachments([message([image])], cached)
    expect(recognizeText).toHaveBeenCalledTimes(1)
    expect(second?.attachments?.[0]?.text).toContain('text 4')
    file = new Uint8Array([1, 2, 3, 4, 5])
    const [third] = await resolveChatAttachments([message([image])], cached)
    expect(recognizeText).toHaveBeenCalledTimes(2)
    expect(third?.attachments?.[0]?.text).toContain('text 5')
  })

  it('does not keep a failed recognition', async () => {
    const recognizeText = vi.fn(() => Promise.reject(new Error('helper down')))
    const failing = deps({ imageInput: () => Promise.resolve({ image: 'text', known: true }), recognizeText, recognized: createRecognizedTextCache() })
    await resolveChatAttachments([message([image])], failing)
    await resolveChatAttachments([message([image])], failing)
    expect(recognizeText).toHaveBeenCalledTimes(2)
  })

  it('inserts a source chip’s stored prompt and does not read a file', async () => {
    const read = vi.fn(() => Promise.resolve(new Uint8Array([1])))
    const chip = { sourceId: 'source_1', title: 'Guide', prompt: `Source “Guide”:\n${'x'.repeat(20)}`, note: '' }
    const attachment = { sourceId: 'source_chip_1', fileName: 'Guide', name: 'Guide', type: 'document', sourceChip: chip }
    const [resolved] = await resolveChatAttachments([message([attachment])], deps({ read }))
    expect(read).not.toHaveBeenCalled()
    expect(resolved?.attachments?.[0]?.text).toBe(chip.prompt)
    expect(resolved?.attachments?.[0]?.sourceChip).toEqual(chip)
  })

  it('asks the model capability only when a message has attachments, and leaves a coding agent\'s alone', async () => {
    const imageInput = vi.fn(() => Promise.resolve({ image: 'tool' as const, known: true }))
    await resolveChatAttachments([message(undefined)], deps({ imageInput }))
    expect(imageInput).not.toHaveBeenCalled()
    const [resolved] = await resolveChatAttachments([message([image])], deps({ imageInput }))
    expect(resolved?.attachments?.[0]).toEqual(image)
  })
})

describe('resolveChatAttachments: an image source with pages (CAM-1 D9)', () => {
  const scan = { sourceId: 'source_scan', fileName: 'pg_000.jpg', name: 'Receipt', type: 'image', contentType: 'image/jpeg' }
  function pagesOf(count: number, stored: Record<number, string> = {}): ChatAttachmentPage[] {
    return Array.from({ length: count }, (_, index) => ({
      id: `pg_${index}`,
      readText: () => Promise.resolve(stored[index] ?? null),
      readImage: () => Promise.resolve(new Uint8Array([index])),
    }))
  }
  const text = { imageInput: () => Promise.resolve({ image: 'text' as const, known: true }) }

  it('gives a vision model every page image, one attachment per page', async () => {
    const [resolved] = await resolveChatAttachments([message([scan])], deps({ readPages: () => Promise.resolve(pagesOf(3)) }))
    expect(resolved?.attachments?.map((attachment) => attachment.name)).toEqual(['Receipt (page 1)', 'Receipt (page 2)', 'Receipt (page 3)'])
    expect(resolved?.attachments?.every((attachment) => attachment.image?.startsWith('data:image/jpeg;base64,'))).toBe(true)
  })

  it('counts the cap in pages: the pages past it go as stored text with a one-line note', async () => {
    const count = maxChatAttachments + 2
    const stored = { [maxChatAttachments]: 'page eleven', [maxChatAttachments + 1]: 'page twelve' }
    const recognizeText = vi.fn(() => Promise.resolve('vision'))
    const [resolved] = await resolveChatAttachments([message([scan])], deps({ readPages: () => Promise.resolve(pagesOf(count, stored)), recognizeText }))
    const attachments = resolved?.attachments ?? []
    expect(attachments.filter((attachment) => attachment.image)).toHaveLength(maxChatAttachments)
    const overflow = attachments.at(-1)
    expect(overflow?.image).toBeUndefined()
    expect(overflow?.text).toContain(`Pages ${maxChatAttachments + 1}-${count} of “Receipt” are sent as text`)
    expect(overflow?.text).toContain(`## Page ${maxChatAttachments + 1}\n\npage eleven`)
    expect(overflow?.text).toContain('page twelve')
    expect(recognizeText).not.toHaveBeenCalled()
  })

  it('gives a model without vision the stored page text, and never runs Vision for a page that has text', async () => {
    const recognizeText = vi.fn(() => Promise.resolve('vision'))
    const [resolved] = await resolveChatAttachments([message([scan])], deps({ ...text, readPages: () => Promise.resolve(pagesOf(2, { 0: 'first words', 1: 'second words' })), recognizeText }))
    expect(resolved?.attachments).toHaveLength(1)
    expect(resolved?.attachments?.[0]?.text).toBe('<attachment name="Receipt" kind="image">\n## Page 1\n\nfirst words\n\n## Page 2\n\nsecond words\n</attachment>')
    expect(recognizeText).not.toHaveBeenCalled()
  })

  it('runs Vision only for the page with no stored text, once across turns', async () => {
    const recognizeText = vi.fn(() => Promise.resolve('read by vision'))
    const cached = deps({ ...text, readPages: () => Promise.resolve(pagesOf(2, { 0: 'stored' })), recognizeText, recognized: createRecognizedTextCache() })
    const [first] = await resolveChatAttachments([message([scan])], cached)
    await resolveChatAttachments([message([scan])], cached)
    expect(recognizeText).toHaveBeenCalledTimes(1)
    expect(first?.attachments?.[0]?.text).toContain('## Page 1\n\nstored\n\n## Page 2\n\nread by vision')
  })

  it('says so when no page has text and the device has no recognizer, and when the pages read empty', async () => {
    const readPages = () => Promise.resolve(pagesOf(1))
    const [none] = await resolveChatAttachments([message([scan])], deps({ ...text, readPages }))
    expect(none?.attachments?.[0]?.text).toContain('text recognition is unavailable')
    const [empty] = await resolveChatAttachments([message([scan])], deps({ ...text, readPages, recognizeText: () => Promise.resolve('') }))
    expect(empty?.attachments?.[0]?.text).toContain('no readable text')
  })

  it('keeps a plain image file on the single-file path when the source has no pages', async () => {
    const [resolved] = await resolveChatAttachments([message([image])], deps({ readPages: () => Promise.resolve(null) }))
    expect(resolved?.attachments?.[0]).toMatchObject({ image: 'data:image/png;base64,iVBORw==' })
  })
})

describe('modelImageInput (capabilities.input)', () => {
  it.each([
    [{ provider: 'anthropic', model: 'claude' }, { image: 'native', known: true }],
    [{ provider: 'mlx', model: 'qwen' }, { image: 'text', known: true }],
    [{ provider: 'openaiCompatible', model: 'local' }, { image: 'text', known: false }],
    [{ provider: 'claude-code', model: 'claude-code' }, { image: 'tool', known: true }],
  ] as const)('%o takes images as %o', async (model, expected) => {
    expect(await modelImageInput(model)).toEqual(expected)
  })

  it('asks Ollama once per model and treats a model it says nothing about as text only', async () => {
    const ollamaTakesImages = vi.fn((model: string) => Promise.resolve(model === 'llava' ? true : model === 'old' ? null : false))
    expect(await modelImageInput({ provider: 'ollama', model: 'llava', baseUrl: 'http://a' }, { ollamaTakesImages })).toEqual({ image: 'native', known: true })
    expect(await modelImageInput({ provider: 'ollama', model: 'llava', baseUrl: 'http://a' }, { ollamaTakesImages })).toEqual({ image: 'native', known: true })
    expect(await modelImageInput({ provider: 'ollama', model: 'qwen3', baseUrl: 'http://a' }, { ollamaTakesImages })).toEqual({ image: 'text', known: true })
    expect(await modelImageInput({ provider: 'ollama', model: 'old', baseUrl: 'http://a' }, { ollamaTakesImages })).toEqual({ image: 'text', known: false })
    expect(ollamaTakesImages).toHaveBeenCalledTimes(3)
  })

  it('words the composer note for a text-only model', () => {
    expect(imageInputNote('qwen3', { image: 'text', known: true })).toBe('qwen3 can\'t see images. It gets the text Apple Vision reads from them.')
    expect(imageInputNote('local', { image: 'text', known: false })).toBe('local doesn\'t say it can see images, so it gets the text Apple Vision reads from them.')
    expect(imageInputNote('claude', { image: 'native', known: true })).toBe('')
  })
})

describe('composerImagesWithoutText (D11, before the message is appended)', () => {
  const pending = (name: string) => ({ id: `att_${name}`, name, type: 'image', file: new File([png], name, { type: 'image/png' }) })
  const textOnlyModel = { provider: 'openaiCompatible', model: 'text-only' } as const

  it('names the images whose recognized text is empty, for a model that cannot see images', async () => {
    const recognize = vi.fn((_bytes: Uint8Array, _mime: string) => Promise.resolve(''))
    await expect(composerImagesWithoutText([pending('blank.png')], textOnlyModel, recognize)).resolves.toEqual([{ sourceId: 'att_blank.png', name: 'blank.png' }])
  })

  it('names nothing when text was read, when the model sees images, or when the device cannot read text', async () => {
    await expect(composerImagesWithoutText([pending('a.png')], textOnlyModel, () => Promise.resolve('Q3'))).resolves.toEqual([])
    await expect(composerImagesWithoutText([pending('b.png')], { provider: 'anthropic', model: 'claude' }, () => Promise.resolve(''))).resolves.toEqual([])
    await expect(composerImagesWithoutText([pending('c.png')], textOnlyModel, undefined)).resolves.toEqual([])
  })
})

const platform = vi.hoisted(() => ({ confirmDestructive: vi.fn() }))
vi.mock('../platform/confirmDestructive', () => ({ confirmDestructiveAction: platform.confirmDestructive }))

describe('confirmEmptyImageText', () => {
  it('names the image and answers what the person chose', async () => {
    platform.confirmDestructive.mockResolvedValue(true)
    await expect(confirmEmptyImageText([image])).resolves.toBe(true)
    expect(platform.confirmDestructive).toHaveBeenCalledWith(expect.objectContaining({ confirmTitle: 'Send Anyway', message: expect.stringContaining('“chart.png”') }))
    platform.confirmDestructive.mockResolvedValue(false)
    await expect(confirmEmptyImageText([image])).resolves.toBe(false)
  })
})
