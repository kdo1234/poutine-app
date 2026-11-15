// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { serializeWorkspaceObject } from '../../domain/objectYaml'
import { createBlankSourceRecord } from '../../domain/sourceCreation'
import { chatSourceStore, readChatSourceFile, readChatSourcePages, readChatSourceText, releaseSourceFromChat } from './chatSourceStore'

const logged = vi.hoisted(() => [] as string[])
vi.mock('../../services/logger', async () => {
  const actual = await vi.importActual<typeof import('../../services/logger')>('../../services/logger')
  return { ...actual, logRuntimeError: (event: string) => { logged.push(event) } }
})
import { pendingSavesSettled } from '../pendingSaves'
import { okObjectMutationReport } from '../../test/objectMutationReportFixtures'

const writeVaultFile = vi.fn(async () => undefined)
vi.mock('../../services/vaultWriteCoordinatorRegistry', () => ({
  vaultWriteCoordinatorFor: () => ({ writeVaultFile, deleteVaultFile: async () => undefined }),
}))

const vaultPath = (id: string) => `/vault/${vaultPathForObject('source', id)}`
const vaultText = vi.hoisted(() => ({ files: new Map<string, string>() }))
vi.mock('../../services/vaultFileRead', () => ({ readVaultTextIfPresent: async (path: string) => vaultText.files.get(path) ?? null }))

describe('chatSourceStore.store (E12)', () => {
  it('is held from the call, through the file read and the asset write, until the record save is dispatched', async () => {
    let release: () => void = () => undefined
    const file = new File([new Uint8Array([1, 2, 3])], 'note.txt', { type: 'text/plain' })
    Object.defineProperty(file, 'arrayBuffer', { value: () => new Promise<ArrayBuffer>((resolve) => { release = () => resolve(new Uint8Array([1, 2, 3]).buffer) }) })
    const saveMany = vi.fn(async () => okObjectMutationReport())
    const answer = chatSourceStore({ vaultPath: '/vault', saveMany }).store(file, 'note.txt', 'chat_a')
    let settled = false
    void pendingSavesSettled().then(() => { settled = true })
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
    expect(settled).toBe(false)
    expect(saveMany).not.toHaveBeenCalled()
    release()
    await answer
    await pendingSavesSettled()
    expect(saveMany).toHaveBeenCalledTimes(1)
  })

  // An image is a one-page source of the page store instead (src/app/captureSourceImages.test.ts).
  it('captures the file as a fresh source linked to the chat, with its asset at assets/<id>/<fileName>', async () => {
    writeVaultFile.mockClear()
    const saveMany = vi.fn(async () => okObjectMutationReport())
    const text = new TextEncoder().encode('meeting notes')
    const store = chatSourceStore({ vaultPath: '/vault', saveMany })
    const first = await store.store(new File([text], 'a.txt', { type: 'text/plain' }), 'a.txt', 'chat_a')
    const second = await store.store(new File([text], 'a.txt', { type: 'text/plain' }), 'a.txt', 'chat_a')
    expect(first.sourceId).toMatch(/^source_/u)
    expect(first.sourceId).not.toBe(second.sourceId)
    expect(first.fileName).toBe('a.txt')
    const calls = saveMany.mock.calls as unknown as Array<[{ mutations: Array<{ kind: string; object: { id: string; chatId: string; assetPath: string } }> }]>
    const saved = calls[0]?.[0].mutations[0]
    expect([saved?.kind, saved?.object.chatId, saved?.object.assetPath]).toEqual(['source', 'chat_a', `assets/${first.sourceId}/a.txt`])
    expect((writeVaultFile.mock.calls[0] as unknown as [string, string])[1]).toBe(`/vault/assets/${first.sourceId}/a.txt`)
  })

  it('logs an unreadable file and answers null', async () => {
    await expect(readChatSourceFile('/vault', { sourceId: 'source_a', fileName: 'note.png' }, async () => { throw new Error('gone') })).resolves.toBeNull()
    expect(logged).toContain('vault.source_read_failed')
  })
})

describe('chatSourceStore.relink (Locate…, design §5)', () => {
  const ref = { sourceId: 'source_a', fileName: 'note.png' }
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  const store = () => chatSourceStore({ vaultPath: '/vault', saveMany: vi.fn(async () => okObjectMutationReport()) })
  const seed = (id: string, patch: Record<string, unknown> = {}) => vaultText.files.set(vaultPath(id), serializeWorkspaceObject('source', { ...createBlankSourceRecord({ id }), name: 'note', assetPath: `assets/${id}/note.png`, ...patch }, { preserveUnknownFrom: null }))
  beforeEach(() => { vaultText.files.clear(); seed('source_a') })

  it('writes the chosen file under the asset path the record already names', async () => {
    writeVaultFile.mockClear()
    await store().relink(ref, new File([png], 'elsewhere.png', { type: 'image/png' }))
    expect(writeVaultFile).toHaveBeenCalledTimes(1)
    const [vault, path, bytes] = writeVaultFile.mock.calls[0] as unknown as [string, string, Uint8Array]
    expect([vault, path.endsWith('source_a/note.png'), Array.from(bytes)]).toEqual(['/vault', true, Array.from(png)])
  })

  it('saves the source with the new file size and type, and keeps the asset path', async () => {
    writeVaultFile.mockClear()
    const saveMany = vi.fn(async () => okObjectMutationReport())
    await chatSourceStore({ vaultPath: '/vault', saveMany }).relink({ sourceId: 'source_a', fileName: 'note.md' }, new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0])], 'chosen.png', { type: 'image/png' }))
    const calls = saveMany.mock.calls as unknown as Array<[{ mutations: Array<{ object: { id: string; assetPath: string; mimeType: string; byteSize: number } }> }]>
    const { id, assetPath, mimeType, byteSize } = calls[0]?.[0].mutations[0]?.object ?? { id: '', assetPath: '', mimeType: '', byteSize: 0 }
    expect({ id, assetPath, mimeType, byteSize }).toEqual({ id: 'source_a', assetPath: 'assets/source_a/note.png', mimeType: 'image/png', byteSize: 13 })
    expect((writeVaultFile.mock.calls[0] as unknown as [string, string])[1]).toMatch(/source_a\/note\.md$/u)
  })

  it('refuses a file the intake checks refuse and writes nothing', async () => {
    writeVaultFile.mockClear()
    await expect(store().relink(ref, new File(['x'], 'old.doc'))).rejects.toThrow(/./u)
    expect(writeVaultFile).not.toHaveBeenCalled()
  })
})

describe('chat source text and release', () => {
  beforeEach(() => vaultText.files.clear())
  const seedSource = (patch: Record<string, unknown>) => vaultText.files.set(vaultPath('source_t'), serializeWorkspaceObject('source', { ...createBlankSourceRecord({ id: 'source_t' }), assetPath: 'assets/source_t/t.pdf', ...patch } as never, { preserveUnknownFrom: null }))

  it('gives the extracted text of an extracted source and null while there is none', async () => {
    seedSource({ extractionStatus: 'extracted', readableText: 'the extract' })
    await expect(readChatSourceText('/vault', 'source_t')).resolves.toBe('the extract')
    seedSource({ extractionStatus: 'unavailable', readableText: '' })
    await expect(readChatSourceText('/vault', 'source_t')).resolves.toBeNull()
    await expect(readChatSourceText('/vault', 'source_missing')).resolves.toBeNull()
  })

  it('gives an image source\'s pages in order, each reading its own JPEG and stored text', async () => {
    seedSource({ mediaType: 'image', assetPath: '', pages: [{ id: 'pg_aaaaaaaaaa', width: 1, height: 1, ocrStatus: 'done' }, { id: 'pg_bbbbbbbbbb', width: 1, height: 1, ocrStatus: 'pending' }] })
    const files = new Map([['/vault/assets/source_t/pg_aaaaaaaaaa.md', 'page one text'], ['/vault/assets/source_t/pg_bbbbbbbbbb.md', '  ']])
    const readBinaryFile = vi.fn(async (path: string) => new TextEncoder().encode(path))
    const readFile = async (path: string) => { const text = files.get(path); if (text === undefined) throw new Error('ENOENT'); return text }
    const pages = await readChatSourcePages('/vault', 'source_t', { readBinaryFile, readFile })
    expect(pages?.map((page) => page.id)).toEqual(['pg_aaaaaaaaaa', 'pg_bbbbbbbbbb'])
    await expect(pages?.[0]?.readText()).resolves.toBe('page one text')
    await expect(pages?.[1]?.readText()).resolves.toBeNull()
    expect(new TextDecoder().decode(await pages?.[1]?.readImage() ?? new Uint8Array())).toBe('/vault/assets/source_t/pg_bbbbbbbbbb.jpg')
  })

  it('gives no pages for a source that is not an image source or is gone', async () => {
    seedSource({ mediaType: 'pdf' })
    await expect(readChatSourcePages('/vault', 'source_t')).resolves.toBeNull()
    await expect(readChatSourcePages('/vault', 'source_missing')).resolves.toBeNull()
    vaultText.files.set(vaultPath('source_t'), 'not: [a source')
    await expect(readChatSourcePages('/vault', 'source_t')).resolves.toBeNull()
  })

  it('releases a source from its chat: only chatId goes, the rest of the record stays', async () => {
    seedSource({ chatId: 'chat_261109_120000_0a0a', name: 'Kept' })
    const saveMany = vi.fn(async () => okObjectMutationReport())
    await releaseSourceFromChat({ vaultPath: '/vault', saveMany }, 'source_t')
    const calls = saveMany.mock.calls as unknown as Array<[{ mutations: Array<{ object: { name: string; chatId?: string } }> }]>
    expect(calls[0]?.[0].mutations[0]?.object).toMatchObject({ name: 'Kept' })
    expect(calls[0]?.[0].mutations[0]?.object.chatId).toBeUndefined()
  })
})
