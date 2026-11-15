// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestVault, type TestVault } from '../test/testVaultFactory'
import { windowSourcePageStore } from './sourcePageWindowPort'
import { sourceRecord } from '../test/recordFixtures'
import { rerunPageOcr } from './pageOcrRerun'

const jpegPage = new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
let vault: TestVault | null = null

function install() {
  vault = createTestVault()
  vault.installElectronApi()
  const api = (window as unknown as { poutine: Record<string, unknown> }).poutine
  api.recognizePage = async () => ({ engine: 'apple-vision', text: 'Receipt total 12', markdown: 'Receipt total 12', blocks: [] })
  delete api.rerunPageOcr
  return { api, root: vault.root }
}

afterEach(() => {
  vault?.cleanup()
  vault = null
})

describe('rerunPageOcr', () => {
  it('on a device without main (iPhone, iPad) re-reads with Vision in the web view and appends the run', async () => {
    const { api, root } = install()
    const source = await windowSourcePageStore(root).createImageSource({ pages: [{ bytes: jpegPage, width: 1200, height: 900, mimeType: 'image/jpeg' }] })
    const pageId = source.pages?.[0]?.id ?? ''
    api.recognizePage = async () => ({ engine: 'apple-vision', text: 'Receipt total 12.50', markdown: 'Receipt total 12.50', blocks: [] })
    const saved = await rerunPageOcr(root, source.id, pageId, 'apple-vision')
    expect(saved.readableText).toBe('Receipt total 12.50')
    await expect(rerunPageOcr(root, source.id, pageId, 'ollama')).rejects.toThrow('The Ollama vision model is not available')
  })

  it('on a device without main reads the agreement threshold from the device settings, not the default', async () => {
    const { api, root } = install()
    const source = await windowSourcePageStore(root).createImageSource({ pages: [{ bytes: jpegPage, width: 1200, height: 900, mimeType: 'image/jpeg' }] })
    const pageId = source.pages?.[0]?.id ?? ''
    const ollamaRun = { engine: 'ollama:qwen2.5vl:7b' as const, text: 'one two three four five six seven eight nine ten', markdown: 'one two three four five six seven eight nine ten', blocks: [], at: '2026-06-01T12:00:00.000Z' }
    await windowSourcePageStore(root).addRun(source.id, pageId, ollamaRun, { choose: true })
    // 8 of 10 words agree (0.8): a lenient device (0.5) uses the Ollama text again, a strict one (0.95) asks for review.
    api.recognizePage = async () => ({ engine: 'apple-vision', text: 'one two three four five six seven eight', markdown: 'one two three four five six seven eight', blocks: [] })
    api.readAppSettings = async () => ({ ocrAgreementThreshold: 0.95 })
    const strict = await rerunPageOcr(root, source.id, pageId, 'apple-vision')
    expect(strict.pages?.[0]).toMatchObject({ ocrStatus: 'review' })
    api.readAppSettings = async () => ({ ocrAgreementThreshold: 0.5 })
    const lenient = await rerunPageOcr(root, source.id, pageId, 'apple-vision')
    expect(lenient.pages?.[0]).toMatchObject({ ocrStatus: 'done', ocrEngine: 'ollama:qwen2.5vl:7b' })
  })

  it('on the Mac asks main, where Vision and Ollama run', async () => {
    const { api, root } = install()
    const inMain = vi.fn(async () => sourceRecord({ id: 'source_260601_120000_0a0a' }))
    api.rerunPageOcr = inMain
    await rerunPageOcr(root, 'source_260601_120000_0a0a', 'pg_abcdef12', 'ollama')
    expect(inMain).toHaveBeenCalledWith(root, 'source_260601_120000_0a0a', 'pg_abcdef12', 'ollama')
  })
})
