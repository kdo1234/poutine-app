import { spawn } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { sourcePagePaths } from '../src/domain/sourcePages'
import { memorySourcePageVault } from '../src/test/memorySourcePageVault'
import { allowLongLivedChild } from '../src/test/childProcessLeakGuard'
import { renderTextPng } from '../src/test/renderTextPng'
import { describeUnlessMissing } from '../src/test/skipPolicy'
import { SpeechHelperHost } from './speechHelperHost'
import { createSourceTextExtractionQueue } from './sourceTextExtractionQueue'

/**
 * Real Apple Vision on a rendered page, through the built speech helper's `recognizePage` and the
 * extraction queue (CAM-5). It runs on a Mac where the helper is built (`npm run mac:speech-helper:build`,
 * or POUTINE_SPEECH_HELPER names one) and says why it skips elsewhere.
 */
const helperPath = process.env.POUTINE_SPEECH_HELPER
  || [join(process.cwd(), 'mac/BluetoothSyncHelper/.build/release/PoutineSpeechHelper'), join(process.cwd(), 'mac/BluetoothSyncHelper/.build/debug/PoutineSpeechHelper')].find((path) => existsSync(path))
/** The newest modification time under `dir` (0 when it does not exist). */
function newestMtimeMs(dir: string): number {
  if (!existsSync(dir)) return 0
  let newest = 0
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) newest = Math.max(newest, statSync(join(entry.parentPath, entry.name)).mtimeMs)
  }
  return newest
}

// A helper built before its commands changed answers nothing to recognizePage and the test would
// time out, so a helper older than the Swift it is built from (the helper package and the shared
// recognizer) skips with a reason instead. POUTINE_SPEECH_HELPER is trusted as given.
const helperSources = ['mac/BluetoothSyncHelper/Sources', 'ios/PoutineSpeechCore/Sources'].map((dir) => join(process.cwd(), dir))
const helperIsStale = Boolean(helperPath && !process.env.POUTINE_SPEECH_HELPER
  && statSync(helperPath).mtimeMs < Math.max(...helperSources.map(newestMtimeMs)))

const skipReason = process.platform !== 'darwin'
  ? 'Apple Vision runs on macOS only'
  : !helperPath ? 'the speech helper is not built (npm run mac:speech-helper:build)'
    : helperIsStale ? 'the built speech helper is older than its Swift sources (npm run mac:speech-helper:build)' : ''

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

describeUnlessMissing(skipReason)('real Vision OCR of a rendered page', () => {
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
