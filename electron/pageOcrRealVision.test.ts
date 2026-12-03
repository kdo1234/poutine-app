import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { afterAll, expect, it } from 'vitest'
import { builtSpeechHelper } from '../scripts/lib/speechHelperPreparation.mjs'
import { sourcePagePaths } from '../src/domain/sourcePages'
import { memorySourcePageVault } from '../src/test/memorySourcePageVault'
import { allowLongLivedChild } from '../src/test/childProcessLeakGuard'
import { renderTextPng } from '../src/test/renderTextPng'
import { describeUnlessMissing, describeOnOs } from '../src/test/skipPolicy'
import { SpeechHelperHost } from './speechHelperHost'
import { createSourceTextExtractionQueue } from './sourceTextExtractionQueue'

/**
 * Real Apple Vision on a rendered page, through the built speech helper's `recognizePage` and the
 * extraction queue (CAM-5). It runs on a Mac where the helper is built (`npm run mac:speech-helper:build`,
 * or POUTINE_SPEECH_HELPER names one) and says why it skips elsewhere. The `native-vision` project's
 * globalSetup (scripts/lib/speechHelperGlobalSetup.mjs) prepares that helper before the run, outside
 * these timeouts: the tests cover reading a page, not the one-time compile of Vision's models, which
 * the host's own preparation and its deadline cover (speechHelperHost.test.ts).
 */
const { path: helperPath, skipReason } = builtSpeechHelper()

const describeRealVision = process.platform === 'darwin' ? describeUnlessMissing(skipReason) : describeOnOs(['darwin'], 'Apple Vision runs on macOS only')

const lines = ['INVOICE 42', 'PURPLE FOX JUMPS', 'TOTAL DUE 58']
const words = ['invoice', '42', 'purple', 'fox', 'jumps', 'total', 'due', '58']

const host = new SpeechHelperHost({
  executablePath: () => helperPath ?? '',
  exists: existsSync,
  spawn: (path) => spawn(path, [], { stdio: ['pipe', 'pipe', 'pipe'] }),
  requestTimeoutMs: 30_000,
})
// The helper is one long-running process for the file, stopped in afterAll.
allowLongLivedChild('PoutineSpeechHelper')
afterAll(() => host.shutdown())

const lowerWords = (text: string) => text.toLowerCase()

describeRealVision('real Vision OCR of a rendered page', () => {
  it('the helper reads every line of the page', async () => {
    const page = await host.recognizePage(renderTextPng(lines))
    expect(page.engine).toBe('apple-vision')
    for (const word of words) expect(lowerWords(page.text)).toContain(word)
    expect(page.blocks.length).toBeGreaterThan(0)
  })

  it('the extraction queue stores the page text and the readable text', async () => {
    const vault = memorySourcePageVault()
    const created = await vault.store.createImageSource({ pages: [{ bytes: renderTextPng(lines), width: 960, height: 328, mimeType: 'image/jpeg' }] })
    const read = (path: string) => vault.files.get(path)
    const queue = createSourceTextExtractionQueue({
      readText: async (_root, path) => { const value = read(path); return value === undefined ? null : typeof value === 'string' ? value : new TextDecoder().decode(value) },
      readBytes: async (_root, path) => { const value = read(path); return value === undefined || typeof value === 'string' ? null : value },
      run: async () => { throw new Error('not a file source') },
      listSourceIds: async () => [created.id],
      log: (event, error) => { throw new Error(`${event}: ${String(error)}`) },
      pageReading: { store: () => vault.store, engines: async () => ({ vision: (bytes) => host.recognizePage(bytes), ollama: null, threshold: 0.7 }) },
    })
    queue.sweep('/vault')
    await queue.idle()
    const saved = vault.source(created.id)
    const pageId = saved.pages?.[0]?.id ?? ''
    expect(saved.pages?.[0]).toMatchObject({ ocrStatus: 'done', ocrEngine: 'apple-vision' })
    const stored = read(sourcePagePaths(created.id, pageId).text)
    for (const word of words) {
      expect(lowerWords(String(stored))).toContain(word)
      expect(lowerWords(saved.readableText ?? '')).toContain(word)
    }
  })
})
