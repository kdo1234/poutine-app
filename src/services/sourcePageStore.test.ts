import { describe, expect, it } from 'vitest'
import type { CapturedPage, OcrRun, RecognizedPage } from '../domain/ocrTypes'
import { parseOcrRuns, sourcePagePaths } from '../domain/sourcePages'
import { recognizerUnavailableError } from './sourcePageStore'
import { memorySourcePageVault } from '../test/memorySourcePageVault'

const memoryVault = memorySourcePageVault

const captured = (byte: number): CapturedPage => ({ bytes: new Uint8Array([byte, byte]), width: 30, height: 40, mimeType: 'image/jpeg' })
const recognized = (text: string): RecognizedPage => ({ engine: 'apple-vision', text, markdown: text, blocks: [{ text, box: { x: 0, y: 0, w: 1, h: 1 }, confidence: 0.9 }] })
const ollamaRun = (text: string): OcrRun => ({ engine: 'ollama:qwen2.5vl:7b', model: 'qwen2.5vl:7b', at: '2026-11-12T11:00:00.000Z', text, markdown: text, blocks: [] })

describe('source page store', () => {
  it('creates a pending one-page source without a recognizer: the image, no text, partial', async () => {
    const vault = memoryVault()
    const created = await vault.store.createImageSource({ pages: [captured(1)], links: { chatId: 'chat_260601_120000_0a0a' } })
    const saved = vault.source(created.id)
    expect(saved).toMatchObject({ mediaType: 'image', mimeType: 'image/jpeg', chatId: 'chat_260601_120000_0a0a', pageCount: 1, extractionStatus: 'partial', name: 'Photo' })
    const [page] = saved.pages ?? []
    expect(page).toEqual({ id: page?.id, width: 30, height: 40, ocrStatus: 'pending' })
    const paths = sourcePagePaths(created.id, page?.id ?? '')
    expect(vault.files.get(paths.image)).toEqual(new Uint8Array([1, 1]))
    expect(vault.files.has(paths.text)).toBe(false)
    expect(saved.assetPath ?? '').toBe('')
  })

  it('reads every page in the creating save: text, runs file and the joined readable text', async () => {
    const vault = memoryVault()
    const texts = ['Page one', 'Page two']
    const created = await vault.store.createImageSource({ pages: [captured(1), captured(2)], name: 'Receipt', recognize: async () => recognized(texts.shift() ?? '') })
    const saved = vault.source(created.id)
    expect(saved).toMatchObject({ name: 'Receipt', extractionStatus: 'extracted', extractionExtractor: 'apple-vision', pageCount: 2 })
    expect(saved.readableText).toBe('## Page 1\n\nPage one\n\n## Page 2\n\nPage two')
    const first = saved.pages?.[0]
    expect(first).toMatchObject({ ocrStatus: 'done', ocrEngine: 'apple-vision' })
    const paths = sourcePagePaths(created.id, first?.id ?? '')
    expect(vault.files.get(paths.text)).toBe('Page one\n')
    expect(parseOcrRuns(vault.files.get(paths.runs) as string).runs).toMatchObject([{ engine: 'apple-vision', text: 'Page one', blocks: [{ confidence: 0.9 }] }])
  })

  it('saves a page whose recognizer failed as failed with the reason, never blocking the source', async () => {
    const vault = memoryVault()
    const created = await vault.store.createImageSource({ pages: [captured(1)], recognize: async () => { throw new Error('Vision is unavailable.') } })
    const saved = vault.source(created.id)
    expect(saved.pages?.[0]).toMatchObject({ ocrStatus: 'failed', ocrReason: 'Vision is unavailable.' })
    expect(saved.extractionStatus).toBe('failed')
  })

  it('saves a page whose recognizer could not run as pending with the reason, also across an IPC hop that keeps only the message', async () => {
    const vault = memoryVault()
    const created = await vault.store.createImageSource({ pages: [captured(1), captured(2)], recognize: async (bytes) => {
      if (bytes[0] === 1) throw recognizerUnavailableError('The speech helper exited with code 1.')
      throw new Error(`Error invoking remote method 'speech:recognizePage': Error: ${recognizerUnavailableError('No helper.').message}`)
    } })
    const pages = vault.source(created.id).pages
    expect(pages?.[0]).toMatchObject({ ocrStatus: 'pending', ocrReason: 'The speech helper exited with code 1.' })
    expect(pages?.[1]).toMatchObject({ ocrStatus: 'pending', ocrReason: 'No helper.' })
  })

  it('appends, reorders and deletes pages, rebuilding the text from the stored page texts', async () => {
    const vault = memoryVault()
    const created = await vault.store.createImageSource({ pages: [captured(1)], recognize: async () => recognized('One') })
    await vault.store.appendPages(created.id, [captured(2)], async () => recognized('Two'))
    let saved = vault.source(created.id)
    const [one, two] = (saved.pages ?? []).map((page) => page.id)
    expect(saved.readableText).toBe('## Page 1\n\nOne\n\n## Page 2\n\nTwo')
    expect(saved.byteSize).toBe(4)

    await vault.store.reorderPages(created.id, [two ?? '', one ?? ''])
    saved = vault.source(created.id)
    expect(saved.readableText).toBe('## Page 1\n\nTwo\n\n## Page 2\n\nOne')
    await expect(vault.store.reorderPages(created.id, [two ?? ''])).rejects.toThrow('every page')

    await vault.store.deletePage(created.id, two ?? '')
    saved = vault.source(created.id)
    expect(saved).toMatchObject({ readableText: 'One', pageCount: 1 })
    const gone = sourcePagePaths(created.id, two ?? '')
    expect([gone.image, gone.text, gone.runs].some((path) => vault.files.has(path))).toBe(false)
    await expect(vault.store.deletePage(created.id, one ?? '')).rejects.toThrow('at least one page')
  })

  it('adds a run: chosen on a pending page, kept aside on a read page, review marks it', async () => {
    const vault = memoryVault()
    const created = await vault.store.createImageSource({ pages: [captured(1)] })
    const pageId = vault.source(created.id).pages?.[0]?.id ?? ''
    await vault.store.addRun(created.id, pageId, ollamaRun('From Ollama'))
    expect(vault.source(created.id)).toMatchObject({ readableText: 'From Ollama', extractionStatus: 'extracted' })
    expect(vault.source(created.id).pages?.[0]).toMatchObject({ ocrStatus: 'done', ocrEngine: 'ollama:qwen2.5vl:7b' })

    await vault.store.addRun(created.id, pageId, { ...ollamaRun('Second'), engine: 'apple-vision' }, { review: 'Review: the engines disagree' })
    const reviewed = vault.source(created.id)
    expect(reviewed.readableText).toBe('From Ollama')
    expect(reviewed.pages?.[0]).toMatchObject({ ocrStatus: 'review', ocrReason: 'Review: the engines disagree', ocrEngine: 'ollama:qwen2.5vl:7b' })
    expect(parseOcrRuns(vault.files.get(sourcePagePaths(created.id, pageId).runs) as string).runs.map((run) => run.text)).toEqual(['From Ollama', 'Second'])
  })

  it('chooses a stored run as the page text; an unknown run index is refused', async () => {
    const vault = memoryVault()
    const created = await vault.store.createImageSource({ pages: [captured(1)], recognize: async () => recognized('Vision text') })
    const pageId = vault.source(created.id).pages?.[0]?.id ?? ''
    await vault.store.addRun(created.id, pageId, ollamaRun('Ollama text'))
    expect(vault.source(created.id).readableText).toBe('Vision text')
    await vault.store.chooseRun(created.id, pageId, 1)
    expect(vault.source(created.id)).toMatchObject({ readableText: 'Ollama text' })
    expect(vault.source(created.id).pages?.[0]?.ocrEngine).toBe('ollama:qwen2.5vl:7b')
    expect(vault.files.get(sourcePagePaths(created.id, pageId).text)).toBe('Ollama text\n')
    await expect(vault.store.chooseRun(created.id, pageId, 5)).rejects.toThrow('not stored')
  })

  it('reads pages with the device recognizer of its port when the caller passes none (D6)', async () => {
    const vault = memorySourcePageVault({ recognize: async () => recognized('Port text') })
    const created = await vault.store.createImageSource({ pages: [captured(1)] })
    expect(vault.source(created.id)).toMatchObject({ readableText: 'Port text', extractionStatus: 'extracted' })
    const appended = await vault.store.appendPages(created.id, [captured(2)], async () => recognized('Caller text'))
    expect(vault.source(appended.id).readableText).toBe('## Page 1\n\nPort text\n\n## Page 2\n\nCaller text')
  })

  it('updates a page from what the job reads: append and choose, review, fail; null when the page or source is gone', async () => {
    const vault = memoryVault()
    const created = await vault.store.createImageSource({ pages: [captured(1), captured(2)], recognize: async () => recognized('Vision') })
    const [first, second] = vault.source(created.id).pages ?? []
    const seen: number[] = []
    const reviewed = await vault.store.updatePage(created.id, first?.id ?? '', (_page, runs) => {
      seen.push(runs.length)
      return { append: ollamaRun('Other'), choose: 0, review: 'Review: the engines disagree' }
    })
    expect(seen).toEqual([1])
    expect(reviewed?.pages?.[0]).toMatchObject({ ocrStatus: 'review', ocrEngine: 'apple-vision', ocrReason: 'Review: the engines disagree' })
    expect(parseOcrRuns(vault.files.get(sourcePagePaths(created.id, first?.id ?? '').runs) as string).runs.map((run) => run.engine)).toEqual(['apple-vision', 'ollama:qwen2.5vl:7b'])
    const failed = await vault.store.updatePage(created.id, second?.id ?? '', () => ({ fail: 'Text recognition failed.' }))
    expect(failed?.pages?.[1]).toMatchObject({ ocrStatus: 'failed', ocrReason: 'Text recognition failed.' })
    expect(await vault.store.updatePage(created.id, second?.id ?? '', () => null)).toBeNull()
    expect(await vault.store.updatePage(created.id, 'pg_gone00', () => ({ fail: 'x' }))).toBeNull()
    expect(await vault.store.updatePage('source_260101_000000_zzzz', first?.id ?? '', () => ({ fail: 'x' }))).toBeNull()
  })
})
