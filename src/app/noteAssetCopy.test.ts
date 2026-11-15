import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeReadModelReader } from '../test/readModelTestClient'
import { adoptNoteImageFromOtherNote, copyNoteAssets, noteAssetMovesForBody, noteBodyCopiedFrom } from './noteAssetCopy'

function installFiles(initial: Record<string, number[]>) {
  const files = new Map(Object.entries(initial).map(([path, bytes]) => [path, new Uint8Array(bytes)]))
  const readBinaryFile = vi.fn(async (path: string) => {
    const bytes = files.get(path)
    if (bytes) return bytes
    throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' })
  })
  const fileExists = vi.fn(async (path: string) => files.has(path))
  const writeBinaryFile = vi.fn(async (path: string, bytes: Uint8Array) => {
    files.set(path, new Uint8Array(bytes))
    return { ok: true as const }
  })
  Object.defineProperty(window, 'poutine', { configurable: true, value: { readBinaryFile, fileExists, writeBinaryFile } })
  return { files, readBinaryFile, fileExists, writeBinaryFile }
}

describe('a body copied out of a note (FR81)', () => {
  it('makes a path into the source note\'s own folder bare, and only that note\'s folder', () => {
    const body = '![a](note/assets/note_a.b/one.png) ![b](assets/note_aXb/two.png) ![c](/assets/note_a.b/three.png)'
    expect(noteBodyCopiedFrom(body, 'note_a.b', 'note_c')).toEqual({
      body: '![a](one.png) ![b](assets/note_aXb/two.png) ![c](three.png)',
      moves: noteAssetMovesForBody('![a](one.png) ![c](three.png)', 'note_a.b', 'note_c'),
    })
  })
})

describe('note asset copies (STORE-9)', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'poutine')
  })

  it('copies the thumbnails and full images a body shows into another note\'s folder', async () => {
    const { files } = installFiles({
      '/vault/note/assets/note_a/abc-shot_thumb.webp': [1],
      '/vault/note/assets/note_a/abc-shot.webp': [2],
    })
    await copyNoteAssets('/vault', noteAssetMovesForBody('[![Image](abc-shot_thumb.webp)](abc-shot.webp) ![gone](missing.png)', 'note_a', 'note_b'))
    expect(files.get('/vault/note/assets/note_b/abc-shot_thumb.webp')).toEqual(new Uint8Array([1]))
    expect(files.get('/vault/note/assets/note_b/abc-shot.webp')).toEqual(new Uint8Array([2]))
    expect(files.has('/vault/note/assets/note_b/missing.png')).toBe(false)
  })

  it('adopts a pasted image from the note whose folder has it', async () => {
    const { files, readBinaryFile, fileExists } = installFiles({
      '/vault/note/assets/note_src/abc-shot_thumb.webp': [1],
      '/vault/note/assets/note_src/abc-shot.webp': [2],
    })
    const objectIdsWithColumnContaining = vi.fn(() => ['note_copy', 'note_src'])
    const adopted = await adoptNoteImageFromOtherNote({
      vaultPath: '/vault',
      noteId: 'note_dst',
      source: 'abc-shot_thumb.webp',
      readModel: fakeReadModelReader({ objectIdsWithColumnContaining }),
    })
    expect(adopted).toBe(true)
    expect(objectIdsWithColumnContaining).toHaveBeenCalledWith(expect.objectContaining({ kind: 'note', column: 'body', text: 'abc-shot_thumb.webp', excludeIds: ['note_dst'] }), expect.anything())
    expect(files.get('/vault/note/assets/note_dst/abc-shot_thumb.webp')).toEqual(new Uint8Array([1]))
    expect(files.get('/vault/note/assets/note_dst/abc-shot.webp')).toEqual(new Uint8Array([2]))
    expect(fileExists).toHaveBeenCalledWith('/vault/note/assets/note_copy/abc-shot_thumb.webp')
    expect(readBinaryFile).not.toHaveBeenCalledWith('/vault/note/assets/note_copy/abc-shot_thumb.webp')
  })

  it('copies nothing when a stat cannot tell whether the source file is there', async () => {
    const readBinaryFile = vi.fn(async () => new Uint8Array([1]))
    const fileExists = vi.fn(async () => { throw Object.assign(new Error('EIO: stat failed'), { code: 'EIO' }) })
    const writeBinaryFile = vi.fn()
    Object.defineProperty(window, 'poutine', { configurable: true, value: { readBinaryFile, fileExists, writeBinaryFile } })
    const adopted = await adoptNoteImageFromOtherNote({
      vaultPath: '/vault',
      noteId: 'note_dst',
      source: 'abc-shot_thumb.webp',
      readModel: fakeReadModelReader({ objectIdsWithColumnContaining: () => ['note_src'] }),
    })
    expect(adopted).toBe(false)
    expect(fileExists).toHaveBeenCalled()
    expect(readBinaryFile).not.toHaveBeenCalled()
    expect(writeBinaryFile).not.toHaveBeenCalled()
  })

  it('copies nothing when the read model cannot say where the image came from', async () => {
    const { writeBinaryFile } = installFiles({ '/vault/note/assets/note_src/abc-shot_thumb.webp': [1] })
    expect(await adoptNoteImageFromOtherNote({ vaultPath: '/vault', noteId: 'note_dst', source: 'abc-shot_thumb.webp', readModel: null })).toBe(false)
    expect(await adoptNoteImageFromOtherNote({
      vaultPath: '/vault',
      noteId: 'note_dst',
      source: 'abc-shot_thumb.webp',
      readModel: fakeReadModelReader({ objectIdsWithColumnContaining: () => { throw new Error('index closed') } }),
    })).toBe(false)
    expect(await adoptNoteImageFromOtherNote({ vaultPath: '/vault', noteId: 'note_dst', source: '../note_src/abc-shot_thumb.webp', readModel: fakeReadModelReader({ objectIdsWithColumnContaining: () => ['note_src'] }) })).toBe(false)
    expect(writeBinaryFile).not.toHaveBeenCalled()
  })
})
