// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { parseWorkspaceObjectForKind } from '../domain/objectYaml'
import { sourcePagePaths } from '../domain/sourcePages'
import type { SourceRecord } from '../domain/types'
import { createTestVault, type TestVault } from '../test/testVaultFactory'
import { windowSourcePageStore } from './sourcePageWindowPort'

// The window page store on a real temp vault through the Electron API: the object, the page
// image and its text land as files, and an object write that lost a race is refused (READ-3).
describe('window source page store', () => {
  let vault: TestVault | undefined
  afterEach(() => vault?.cleanup())

  it('writes the page files and the source through the vault write path', async () => {
    vault = createTestVault()
    vault.installElectronApi()
    const store = windowSourcePageStore(vault.root)
    const created = await store.createImageSource({
      pages: [{ bytes: new Uint8Array([255, 216, 255]), width: 4, height: 3, mimeType: 'image/jpeg' }],
      recognize: async () => ({ engine: 'apple-vision', text: 'Total 12', markdown: 'Total 12', blocks: [] }),
    })
    const saved = parseWorkspaceObjectForKind(vault.readObjectFile('source', created.id), 'source') as SourceRecord
    const pageId = saved.pages?.[0]?.id ?? ''
    expect(saved).toMatchObject({ readableText: 'Total 12', pageCount: 1 })
    expect([...vault.readBinaryFile(sourcePagePaths(created.id, pageId).image)]).toEqual([255, 216, 255])
    expect(vault.readFile(sourcePagePaths(created.id, pageId).text)).toBe('Total 12\n')

    await store.deletePage(created.id, pageId).catch(() => undefined)
    // A source keeps its last page: nothing was deleted.
    expect(vault.readFile(sourcePagePaths(created.id, pageId).text)).toBe('Total 12\n')
  })

  it('refuses to overwrite a source file another writer changed during the job', async () => {
    vault = createTestVault()
    vault.installElectronApi()
    const store = windowSourcePageStore(vault.root)
    const page = { bytes: new Uint8Array([1]), width: 1, height: 1, mimeType: 'image/jpeg' as const }
    const created = await store.createImageSource({ pages: [page] })
    const pageId = (parseWorkspaceObjectForKind(vault.readObjectFile('source', created.id), 'source') as SourceRecord).pages?.[0]?.id ?? ''
    const testVault = vault
    const api = (window as unknown as { poutine: { readFile: (path: string) => Promise<string | null> } }).poutine
    const read = api.readFile.bind(api)
    let edited = false
    // The job reads the source, then another writer's edit lands before the job's own object write.
    api.readFile = async (path) => {
      const text = await read(path)
      if (!edited && path.endsWith(`source/${created.id}.toml`) && text) {
        edited = true
        testVault.writeFile(`source/${created.id}.toml`, `${text}# edited elsewhere\n`)
      }
      return text
    }
    const racing = store.addRun(created.id, pageId, {
      engine: 'apple-vision', text: 'x', markdown: 'x', blocks: [], at: '2026-11-12T10:00:00.000Z',
    })
    await expect(racing).rejects.toThrow('changed on disk')
  })
})
