import { describe, expect, it } from 'vitest'
import { enginesDisagreeReason } from '../src/domain/ocrAgreement'
import type { CapturedPage, RecognizedPage } from '../src/domain/ocrTypes'
import { ocrRunOf, parseOcrRuns, sourcePagePaths } from '../src/domain/sourcePages'
import type { PageOcrEngines } from '../src/services/pageOcr'
import { recognizerUnavailableError, type RecognizePage } from '../src/services/sourcePageStore'
import { memorySourcePageVault } from '../src/test/memorySourcePageVault'
import { createSourceTextExtractionQueue } from './sourceTextExtractionQueue'

const root = '/vault'
const page = (byte: number): CapturedPage => ({ bytes: new Uint8Array([byte, byte, byte]), width: 30, height: 40, mimeType: 'image/jpeg' })
const vision = (text: string): RecognizedPage => ({ engine: 'apple-vision', text, markdown: text, blocks: [{ text, box: { x: 0.1, y: 0.1, w: 0.8, h: 0.1 }, confidence: 0.9 }] })
const ollamaReading = (markdown: string): RecognizedPage => ({ engine: 'ollama:qwen2.5vl:7b', text: markdown.replace(/[#*]/gu, '').trim(), markdown, blocks: [] })
const pageText = 'Invoice 42\nThe quick brown fox jumps over the lazy dog'

/** Recognizers that answer by the page bytes' first byte, as the real ones answer by the image. */
function byPage(answers: Record<number, () => RecognizedPage>): RecognizePage & { calls: number[] } {
  const calls: number[] = []
  const recognize = async (bytes: Uint8Array) => {
    const key = bytes[0] ?? 0
    calls.push(key)
    const answer = answers[key]
    if (!answer) throw new Error('Text recognition failed.')
    return answer()
  }
  return Object.assign(recognize, { calls })
}

async function setup(options: { pages: CapturedPage[]; engines: Partial<PageOcrEngines>; beforeJob?: () => void }) {
  const vault = memorySourcePageVault(options.beforeJob ? { beforeJob: () => options.beforeJob?.() } : {})
  const created = await vault.store.createImageSource({ pages: options.pages })
  const logged: string[] = []
  const queue = createSourceTextExtractionQueue({
    readText: async (_root, path) => {
      const value = vault.files.get(path)
      return value === undefined ? null : typeof value === 'string' ? value : new TextDecoder().decode(value)
    },
    readBytes: async (_root, path) => {
      const value = vault.files.get(path)
      return value === undefined ? null : typeof value === 'string' ? new TextEncoder().encode(value) : value
    },
    run: async () => { throw new Error('an image source is written only through the page store') },
    listSourceIds: async () => [created.id],
    log: (event) => { logged.push(event) },
    pageReading: {
      store: () => vault.store,
      engines: async () => ({ vision: null, ollama: null, threshold: 0.7, ...options.engines }),
    },
  })
  const run = async () => {
    queue.sweep(root)
    await queue.idle()
  }
  const pages = () => vault.source(created.id).pages ?? []
  const runsOf = (pageId: string) => {
    const text = vault.files.get(sourcePagePaths(created.id, pageId).runs)
    return typeof text === 'string' ? parseOcrRuns(text).runs : []
  }
  const textOf = (pageId: string) => vault.files.get(sourcePagePaths(created.id, pageId).text)
  return { vault, id: created.id, run, pages, runsOf, textOf, logged }
}

describe('source text extraction queue: image pages', () => {
  it('reads a pending page with Vision: runs file, page text, joined readable text, done', async () => {
    const recognize = byPage({ 1: () => vision(pageText), 2: () => vision('Second page') })
    const test = await setup({ pages: [page(1), page(2)], engines: { vision: recognize } })
    await test.run()
    const [first, second] = test.pages()
    expect(first).toMatchObject({ ocrStatus: 'done', ocrEngine: 'apple-vision' })
    expect(second).toMatchObject({ ocrStatus: 'done', ocrEngine: 'apple-vision' })
    expect(test.textOf(first?.id ?? '')).toBe(`${pageText}\n`)
    expect(test.runsOf(first?.id ?? '')).toMatchObject([{ engine: 'apple-vision', text: pageText }])
    expect(test.vault.source(test.id)).toMatchObject({ readableText: `## Page 1\n\n${pageText}\n\n## Page 2\n\nSecond page`, extractionStatus: 'extracted' })
  })

  it('a Vision failure fails that page with the reason; the other pages are still read', async () => {
    const test = await setup({ pages: [page(9), page(2)], engines: { vision: byPage({ 2: () => vision('Second page') }) } })
    await test.run()
    const [first, second] = test.pages()
    expect(first).toMatchObject({ ocrStatus: 'failed', ocrReason: 'Text recognition failed.' })
    expect(second).toMatchObject({ ocrStatus: 'done' })
    expect(test.vault.source(test.id)).toMatchObject({ readableText: '## Page 2\n\nSecond page', extractionStatus: 'partial' })
  })

  it('an Ollama reading that agrees becomes the page text', async () => {
    const ollama = byPage({ 1: () => ollamaReading('# Invoice 42\n\nThe quick brown fox jumps over the lazy dog') })
    const test = await setup({ pages: [page(1)], engines: { vision: byPage({ 1: () => vision(pageText) }), ollama: { model: 'qwen2.5vl:7b', recognize: ollama } } })
    await test.run()
    const [first] = test.pages()
    expect(first).toMatchObject({ ocrStatus: 'done', ocrEngine: 'ollama:qwen2.5vl:7b' })
    expect(test.runsOf(first?.id ?? '').map((run) => [run.engine, run.model])).toEqual([['apple-vision', undefined], ['ollama:qwen2.5vl:7b', 'qwen2.5vl:7b']])
    expect(test.textOf(first?.id ?? '')).toBe('# Invoice 42\n\nThe quick brown fox jumps over the lazy dog\n')
  })

  it('an Ollama reading that disagrees keeps the Vision text and asks for review', async () => {
    const ollama = byPage({ 1: () => ollamaReading('Grocery list: apples, pears') })
    const test = await setup({ pages: [page(1)], engines: { vision: byPage({ 1: () => vision(pageText) }), ollama: { model: 'qwen2.5vl:7b', recognize: ollama } } })
    await test.run()
    const [first] = test.pages()
    expect(first).toMatchObject({ ocrStatus: 'review', ocrEngine: 'apple-vision', ocrReason: enginesDisagreeReason })
    expect(test.textOf(first?.id ?? '')).toBe(`${pageText}\n`)
    expect(test.vault.source(test.id).readableText).toBe(pageText)
  })

  it('without the Ollama pass (off, model missing, remote without consent) a page gets no Ollama run', async () => {
    const test = await setup({ pages: [page(1)], engines: { vision: byPage({ 1: () => vision(pageText) }), ollama: null } })
    await test.run()
    const [first] = test.pages()
    expect(test.runsOf(first?.id ?? '').map((run) => run.engine)).toEqual(['apple-vision'])
  })

  it('a failed Ollama call leaves the Vision text and is logged', async () => {
    const test = await setup({ pages: [page(1)], engines: { vision: byPage({ 1: () => vision(pageText) }), ollama: { model: 'qwen2.5vl:7b', recognize: byPage({}) } } })
    await test.run()
    expect(test.pages()[0]).toMatchObject({ ocrStatus: 'done', ocrEngine: 'apple-vision' })
    expect(test.logged).toEqual(['source_text.ollama_failed'])
  })

  it('a page deleted while Vision reads it is skipped; a page added meanwhile is kept and read next', async () => {
    let test: Awaited<ReturnType<typeof setup>> | null = null
    const byKey = byPage({ 2: () => vision('Second page'), 3: () => vision('Third page'), 1: () => vision('Deleted page') })
    const recognize = Object.assign(async (bytes: Uint8Array) => {
      if (bytes[0] === 1 && test) {
        // Another writer, while the recognizer runs: page 1 is deleted and a page is added.
        await test.vault.store.deletePage(test.id, test.pages()[0]?.id ?? '')
        await test.vault.store.appendPages(test.id, [page(3)])
      }
      return byKey(bytes)
    }, { calls: byKey.calls })
    test = await setup({ pages: [page(1), page(2)], engines: { vision: recognize } })
    await test.run()
    expect(test.pages().map((entry) => entry.ocrStatus)).toEqual(['done', 'pending'])
    expect([...test.vault.files.values()].some((value) => value === 'Deleted page\n')).toBe(false)
    await test.run()
    expect(test.pages().map((entry) => entry.ocrStatus)).toEqual(['done', 'done'])
    expect(test.vault.source(test.id).readableText).toBe('## Page 1\n\nSecond page\n\n## Page 2\n\nThird page')
  })

  it('a page another device read while Vision ran keeps that reading', async () => {
    let test: Awaited<ReturnType<typeof setup>> | null = null
    const recognize: RecognizePage = async () => {
      // Another device, while this recognizer runs: it reads the page.
      await test?.vault.store.addRun(test.id, test.pages()[0]?.id ?? '', ocrRunOf(vision('Read elsewhere'), '2026-06-01T12:00:00.000Z'))
      return vision('Read here')
    }
    test = await setup({ pages: [page(1)], engines: { vision: recognize } })
    await test.run()
    const [first] = test.pages()
    expect(first).toMatchObject({ ocrStatus: 'done' })
    expect(test.textOf(first?.id ?? '')).toBe('Read elsewhere\n')
    expect(test.runsOf(first?.id ?? '')).toHaveLength(1)
  })

  it('a recognizer that could not run leaves the page pending with the reason; the next sweep reads it', async () => {
    let up = false
    const recognize: RecognizePage = async () => {
      if (!up) throw recognizerUnavailableError('The speech helper exited with code 1.')
      return vision('Now it reads')
    }
    const test = await setup({ pages: [page(1)], engines: { vision: recognize } })
    await test.run()
    expect(test.pages()[0]).toMatchObject({ ocrStatus: 'pending', ocrReason: 'The speech helper exited with code 1.' })
    up = true
    await test.run()
    expect(test.pages()[0]).toMatchObject({ ocrStatus: 'done', ocrEngine: 'apple-vision' })
    expect(test.pages()[0]?.ocrReason).toBeUndefined()
  })

  it('no recognizer at all leaves the page pending with a reason, written once', async () => {
    const test = await setup({ pages: [page(1)], engines: { vision: null } })
    await test.run()
    expect(test.pages()[0]).toMatchObject({ ocrStatus: 'pending' })
    expect(test.pages()[0]?.ocrReason).toMatch(/not available/u)
    const files = new Map(test.vault.files)
    await test.run()
    expect(test.vault.files).toEqual(files)
  })

  it('a second sweep does nothing', async () => {
    const recognize = byPage({ 1: () => vision(pageText) })
    const ollama = byPage({ 1: () => ollamaReading('Grocery list') })
    const test = await setup({ pages: [page(1)], engines: { vision: recognize, ollama: { model: 'qwen2.5vl:7b', recognize: ollama } } })
    await test.run()
    const jobs = test.vault.jobCount()
    const files = new Map(test.vault.files)
    await test.run()
    expect(recognize.calls).toEqual([1])
    expect(ollama.calls).toEqual([1])
    expect(test.vault.jobCount()).toBe(jobs)
    expect(test.vault.files).toEqual(files)
  })
})
