import { describe, expect, it } from 'vitest'
import { enginesDisagreeReason } from '../domain/ocrAgreement'
import type { RecognizedPage } from '../domain/ocrTypes'
import { parseOcrRuns, sourcePagePaths } from '../domain/sourcePages'
import { memorySourcePageVault } from '../test/memorySourcePageVault'
import { rerunPageOcrWith, type PageOcrEngines } from './pageOcr'

const text = 'Invoice 42\nThe quick brown fox jumps over the lazy dog'
const reading = (engine: RecognizedPage['engine'], value: string): RecognizedPage => ({ engine, text: value, markdown: value, blocks: [] })

async function setup(engines: Partial<PageOcrEngines>) {
  const vault = memorySourcePageVault({ recognize: async () => reading('apple-vision', text) })
  const created = await vault.store.createImageSource({ pages: [{ bytes: new Uint8Array([1]), width: 1, height: 1, mimeType: 'image/jpeg' }] })
  const pageId = created.pages?.[0]?.id ?? ''
  const deps = {
    store: vault.store,
    readBytes: async (path: string) => (vault.files.get(path) as Uint8Array | undefined) ?? null,
    readText: async (path: string) => (vault.files.get(path) as string | undefined) ?? null,
    engines: { vision: null, ollama: null, threshold: 0.7, ...engines },
    now: () => '2026-11-12T12:00:00.000Z',
  }
  const engineList = () => parseOcrRuns(vault.files.get(sourcePagePaths(created.id, pageId).runs) as string).runs.map((run) => run.engine)
  return { vault, id: created.id, pageId, deps, engineList }
}

describe('rerunPageOcrWith', () => {
  it('appends an Ollama run and chooses it when it agrees', async () => {
    const test = await setup({ ollama: { model: 'qwen2.5vl:7b', recognize: async () => reading('ollama:qwen2.5vl:7b', `# ${text}`) } })
    const saved = await rerunPageOcrWith(test.deps, test.id, test.pageId, 'ollama')
    expect(saved.pages?.[0]).toMatchObject({ ocrStatus: 'done', ocrEngine: 'ollama:qwen2.5vl:7b' })
    expect(test.engineList()).toEqual(['apple-vision', 'ollama:qwen2.5vl:7b'])
  })

  it('a Vision re-run after a disagreeing Ollama run still asks for review', async () => {
    const test = await setup({
      vision: async () => reading('apple-vision', text),
      ollama: { model: 'm', recognize: async () => reading('ollama:m', 'Unrelated words here') },
    })
    await rerunPageOcrWith(test.deps, test.id, test.pageId, 'ollama')
    const saved = await rerunPageOcrWith(test.deps, test.id, test.pageId, 'apple-vision')
    expect(saved.pages?.[0]).toMatchObject({ ocrStatus: 'review', ocrEngine: 'apple-vision', ocrReason: enginesDisagreeReason })
    expect(test.engineList()).toEqual(['apple-vision', 'ollama:m', 'apple-vision'])
  })

  it('refuses an engine this device does not have, and a page that is gone', async () => {
    const test = await setup({})
    await expect(rerunPageOcrWith(test.deps, test.id, test.pageId, 'ollama')).rejects.toThrow('The Ollama vision model is not available')
    await expect(rerunPageOcrWith(test.deps, test.id, test.pageId, 'apple-vision')).rejects.toThrow('Text recognition is not available on this device.')
    const withVision = { ...test.deps, engines: { ...test.deps.engines, vision: async () => reading('apple-vision', text) } }
    await expect(rerunPageOcrWith(withVision, test.id, 'pg_gone00', 'apple-vision')).rejects.toThrow('That page image is not in the vault yet.')
  })
})
