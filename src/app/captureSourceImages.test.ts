// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseWorkspaceObjectForKind } from '../domain/objectYaml'
import { sourcePagePaths } from '../domain/sourcePages'
import type { SourceRecord } from '../domain/types'
import { createTestVault, type TestVault } from '../test/testVaultFactory'
import { saveCapturedFiles, saveCapturedPages } from './captureSourceActions'

// An image dropped, imported, shared or attached becomes a one-page image source on a real temp
// vault (D2, D3): the page is the normalized JPEG (D4), read with Vision in the same save (D6).
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const jpegPage = new Uint8Array([0xff, 0xd8, 0xff, 0xd9])

describe('image intake', () => {
  let vault: TestVault | undefined
  afterEach(() => vault?.cleanup())

  function install(options: { recognize?: boolean } = {}) {
    vault = createTestVault()
    vault.installElectronApi()
    const api = (window as unknown as { poutine: Record<string, unknown> }).poutine
    const normalize = vi.fn(async (_bytes: Uint8Array, _mime: string) => ({ bytes: jpegPage, width: 1200, height: 900, mimeType: 'image/jpeg' as const }))
    api.normalizePageImage = normalize
    if (options.recognize) api.recognizePage = async () => ({ engine: 'apple-vision', text: 'Receipt total 12', markdown: 'Receipt total 12', blocks: [] })
    else delete api.recognizePage
    const save = vi.fn(async () => undefined)
    return { root: vault.root, normalize, save, vault }
  }

  it('saves the normalized page as the source with no asset path, its text read in the same save', async () => {
    const { root, normalize, save, vault: testVault } = install({ recognize: true })
    const outcome = await saveCapturedFiles({ vaultPath: root, origin: 'sources-drop', save, links: { projectId: 'project_a' } }, [{ name: 'Receipt.png', bytes: png }])
    expect(outcome.refusals).toEqual([])
    const created = outcome.saved[0]?.source
    expect(normalize).toHaveBeenCalledWith(png, 'image/png')
    const saved = parseWorkspaceObjectForKind(testVault.readObjectFile('source', created?.id ?? ''), 'source') as SourceRecord
    expect(saved).toMatchObject({ mediaType: 'image', mimeType: 'image/jpeg', name: 'Receipt.png', originalFileName: 'Receipt.png', projectId: 'project_a', pageCount: 1, readableText: 'Receipt total 12' })
    expect(saved.assetPath ?? '').toBe('')
    expect(saved.id).toBe(`source_file_${saved.contentHash.slice(0, 12)}`)
    const page = saved.pages?.[0]
    expect(page).toMatchObject({ width: 1200, height: 900, ocrStatus: 'done', ocrEngine: 'apple-vision' })
    expect([...testVault.readBinaryFile(sourcePagePaths(saved.id, page?.id ?? '').image)]).toEqual([...jpegPage])
    // The source is the page store's own save; the capture save is only for a companion note.
    expect(save).not.toHaveBeenCalled()
  })

  // CAM-7: Quick Entry's camera capture of N pages is one source with N pages, linked like its other captures.
  it('saves a three-page camera capture as ONE source linked to the project, its text the companion note', async () => {
    const { root, save, vault: testVault } = install()
    const pages = [1, 2, 3].map((n) => ({ bytes: new Uint8Array([0xff, 0xd8, n, 0xff, 0xd9]), width: 1200, height: 900, mimeType: 'image/jpeg' as const }))
    const outcome = await saveCapturedPages({ vaultPath: root, save, links: { projectId: 'project_a' }, note: 'Whiteboard' }, pages)
    expect(outcome.refusals).toEqual([])
    expect(outcome.saved).toHaveLength(1)
    const saved = parseWorkspaceObjectForKind(testVault.readObjectFile('source', outcome.saved[0]?.source.id ?? ''), 'source') as SourceRecord
    expect(saved).toMatchObject({ mediaType: 'image', projectId: 'project_a', pageCount: 3 })
    expect(saved.pages).toHaveLength(3)
    expect(save).toHaveBeenCalledWith([expect.objectContaining({ kind: 'note', object: expect.objectContaining({ sourceId: saved.id, body: 'Whiteboard', projectId: 'project_a' }) })])
  })

  it('keeps the pages pending without a recognizer, and the same image again keeps the source as it is', async () => {
    const { root, normalize, save } = install()
    const first = await saveCapturedFiles({ vaultPath: root, origin: 'import', save }, [{ name: 'Shot.png', bytes: png }])
    expect(first.saved[0]?.source.pages?.[0]?.ocrStatus).toBe('pending')
    const again = await saveCapturedFiles({ vaultPath: root, origin: 'import', save, note: 'Seen twice' }, [{ name: 'Shot.png', bytes: png }])
    expect(again.saved[0]).toMatchObject({ updated: true, source: { id: first.saved[0]?.source.id, pages: first.saved[0]?.source.pages } })
    expect(normalize).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith([expect.objectContaining({ kind: 'note', object: expect.objectContaining({ body: 'Seen twice', sourceId: first.saved[0]?.source.id }) })])
  })

  it('refuses an image the normalizer cannot read and saves nothing', async () => {
    const { root, normalize, save, vault: testVault } = install()
    normalize.mockRejectedValueOnce(new Error('That image could not be read.'))
    const outcome = await saveCapturedFiles({ vaultPath: root, origin: 'chat', save, links: { chatId: 'chat_260601_120000_0a0a' } }, [{ name: 'Broken.png', bytes: png }])
    expect(outcome).toEqual({ saved: [], refusals: ['“Broken.png” wasn\'t saved: That image could not be read.'] })
    expect(testVault.listFiles().filter((file) => /source|assets/u.test(file.path))).toEqual([])
  })
})
