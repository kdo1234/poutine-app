import { describe, expect, it, vi } from 'vitest'

const logged = vi.hoisted(() => [] as string[])
vi.mock('../services/logger', async () => {
  const actual = await vi.importActual<typeof import('../services/logger')>('../services/logger')
  return { ...actual, logRuntimeError: (event: string) => { logged.push(event) } }
})
import { parseWorkspaceObjectForKind } from '../domain/objectYaml'
import type { NoteRecord } from '../domain/types'
import { fakeReadModelReader, testReadModelReader } from '../test/readModelTestClient'
import { createTestVault, seededNote } from '../test/testVaultFactory'
import { createAppVaultWriteCoordinator } from './appVaultWriteCoordinator'
import { createLocalObjectMergeHints } from '../services/localObjectMergeHints'
import { noteAssetPathsSafeToDelete, noteAssetStem, requestNoteAssetCleanup } from './noteAssetCleanup'
import { at } from '../test/at';

const image = 'note/assets/note_aaaa0001/abc123-shot'

async function vaultWithImage(otherNoteBody: string) {
  const vault = createTestVault({
    objects: [
      { kind: 'note', object: seededNote({ id: 'note_aaaa0001', body: 'Mine\n\n![Shot](abc123-shot_thumb.webp)', people: [] }) },
      { kind: 'note', object: seededNote({ id: 'note_bbbb0002', body: otherNoteBody, people: [] }) },
    ],
  })
  vault.writeFile(`${image}.webp`, new Uint8Array([1]))
  vault.writeFile(`${image}_thumb.webp`, new Uint8Array([2]))
  vault.installElectronApi()
  const { index } = await vault.rebuildIndex()
  const coordinator = createAppVaultWriteCoordinator({
    vaultPath: vault.root,
    readModel: testReadModelReader(index),
    setWorkspaceObjects: vi.fn(),
    setPersistedObjectIds: vi.fn(),
    localObjectMergeHintsRef: { current: createLocalObjectMergeHints() },
  })
  const note = parseWorkspaceObjectForKind(vault.readObjectFile('note', 'note_aaaa0001'), 'note') as NoteRecord
  const paths = [`${vault.root}/${image}_thumb.webp`, `${vault.root}/${image}.webp`]
  const exists = (relative: string) => { try { vault.readBinaryFile(relative); return true } catch { return false } }
  return { vault, coordinator, note, paths, exists }
}

type ImageVault = Awaited<ReturnType<typeof vaultWithImage>>

/** Requests the cleanup, then saves the note without the image. */
async function saveWithoutImage({ coordinator, note, paths, vault }: ImageVault) {
  requestNoteAssetCleanup(vault.root, note.id, paths)
  await coordinator.saveObjectMutation(vault.root, 'note', { ...note, body: 'Mine' }, 1)
  await coordinator.flush()
}

async function expectCleanupDeletes(setup: ImageVault) {
  await saveWithoutImage(setup)
  // The reference check is an async read; the deletes it allows are queued after it.
  await vi.waitFor(async () => {
    await setup.coordinator.flush()
    expect(setup.exists(`${image}.webp`)).toBe(false)
  })
  expect(setup.exists(`${image}_thumb.webp`)).toBe(false)
}

async function expectCleanupKeeps(setup: ImageVault) {
  await saveWithoutImage(setup)
  await new Promise((resolve) => setTimeout(resolve, 0))
  await setup.coordinator.flush()
  expect(setup.exists(`${image}.webp`)).toBe(true)
  expect(setup.exists(`${image}_thumb.webp`)).toBe(true)
}

describe('note image cleanup (READ-2, STORE-9)', () => {
  it('a full image and its thumbnail share one stem', () => {
    expect(noteAssetStem('/v/note/assets/n/abc123-shot_thumb.webp')).toBe('abc123-shot')
    expect(noteAssetStem('/v/note/assets/n/abc123-shot.webp')).toBe('abc123-shot')
    expect(noteAssetStem('/v/note/assets/n/abc123-shot_thumb-heic.jpg')).toBe('abc123-shot')
  })

  it('deletes the image files only after the note saves without them and no other note references them', async () => {
    const setup = await vaultWithImage('Unrelated')
    expect(setup.exists(`${image}.webp`)).toBe(true)
    await expectCleanupDeletes(setup)
  })

  it('keeps the files while another note still references the image', async () => {
    await expectCleanupKeeps(await vaultWithImage('Copied ![Shot](../note_aaaa0001/abc123-shot_thumb.webp)'))
  })

  it('keeps the files while another note shows the image without a copy of its own (it is copied from here)', async () => {
    await expectCleanupKeeps(await vaultWithImage('Pasted ![Shot](abc123-shot_thumb.webp)'))
  })

  it('deletes the files when the other notes that show the image have their own copies (a clone, a pasted image)', async () => {
    const setup = await vaultWithImage('Clone ![Shot](abc123-shot_thumb.webp)')
    // The other note's image resolves in its own folder, where it has its own copy.
    setup.vault.writeFile('note/assets/note_bbbb0002/abc123-shot_thumb.webp', new Uint8Array([3]))
    setup.vault.writeFile('note/assets/note_bbbb0002/abc123-shot.webp', new Uint8Array([4]))
    await expectCleanupDeletes(setup)
    expect(setup.exists('note/assets/note_bbbb0002/abc123-shot_thumb.webp')).toBe(true)
  })

  it('keeps the files when a stat cannot tell whether another note has its own copy', async () => {
    const setup = await vaultWithImage('Clone ![Shot](abc123-shot_thumb.webp)')
    setup.vault.writeFile('note/assets/note_bbbb0002/abc123-shot_thumb.webp', new Uint8Array([3]))
    setup.vault.writeFile('note/assets/note_bbbb0002/abc123-shot.webp', new Uint8Array([4]))
    const fileExists = window.poutine?.fileExists
    expect(fileExists).toEqual(expect.any(Function))
    vi.mocked(fileExists!).mockRejectedValue(Object.assign(new Error('EIO: stat failed'), { code: 'EIO' }))
    await expectCleanupKeeps(setup)
    expect(setup.exists('note/assets/note_bbbb0002/abc123-shot.webp')).toBe(true)
  })

  it('keeps the files when the read model cannot answer, or the saved note still has the image', async () => {
    const noOtherLinker = vi.fn((_args: { paths: readonly string[] }) => [])
    const answering = fakeReadModelReader({ fileLinkers: noOtherLinker })
    const image = ['/v/x/note/assets/note_aaaa0001/abc-shot.webp']
    expect(await noteAssetPathsSafeToDelete('/v/x', 'note_aaaa0001', 'Mine', image, null)).toEqual([])
    expect(await noteAssetPathsSafeToDelete('/v/x', 'note_aaaa0001', 'Mine', image, fakeReadModelReader({ fileLinkers: () => { throw new Error('db closed') } }))).toEqual([])
    expect(await noteAssetPathsSafeToDelete('/v/x', 'note_aaaa0001', 'Mine', image, fakeReadModelReader({}))).toEqual([])
    expect(await noteAssetPathsSafeToDelete('/v/x', 'note_aaaa0001', '![](abc-shot_thumb.webp)', image, answering)).toEqual([])
    const both = [...image, '/v/x/note/assets/note_aaaa0001/other-pic.webp']
    expect(await noteAssetPathsSafeToDelete('/v/x', 'note_aaaa0001', 'Mine', both, answering)).toEqual(both)
    expect(noOtherLinker).toHaveBeenCalledTimes(1)
    expect(noOtherLinker).toHaveBeenCalledWith({ paths: ['note/assets/note_aaaa0001/abc-shot.webp', 'note/abc-shot.webp', 'note_aaaa0001/abc-shot.webp', 'note/assets/note_aaaa0001/other-pic.webp', 'note/other-pic.webp', 'note_aaaa0001/other-pic.webp'] }, 'vault_test')
  })

  it('keeps an image another kind of object links by path', async () => {
    const linker = { kind: 'report', id: 'report_a', field: 'body', toPath: 'note/assets/note_aaaa0001/abc-shot.webp', n: 1, isImage: true }
    const reader = fakeReadModelReader({ fileLinkers: () => [linker] })
    expect(await noteAssetPathsSafeToDelete('/v/x', 'note_aaaa0001', 'Mine', ['/v/x/note/assets/note_aaaa0001/abc-shot.webp'], reader)).toEqual([])
  })

  it('stats every image path together, keeps list order, and an unknown stat keeps that file', async () => {
    const calls: string[] = []
    const pending: Array<{ resolve: (present: boolean) => void; reject: (error: unknown) => void }> = []
    const previous = window.poutine
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        fileExists: (path: string) => new Promise<boolean>((resolve, reject) => {
          calls.push(path)
          pending.push({ resolve, reject })
        }),
      },
    })
    const paths = [
      '/vault/note/assets/note_aaaa0001/abc-shot.webp',
      '/vault/note/assets/note_aaaa0001/other-pic.webp',
    ]
    const link = (toPath: string) => ({ kind: 'note', id: 'note_other', field: 'body', toPath, n: 1, isImage: true })
    const reader = fakeReadModelReader({
      fileLinkers: () => [link('note/abc-shot.webp'), link('note/other-pic.webp')],
    })
    try {
      const running = noteAssetPathsSafeToDelete('/vault', 'note_aaaa0001', 'Mine', paths, reader)
      await vi.waitFor(() => expect(calls).toEqual([
        '/vault/note/assets/note_other/abc-shot.webp',
        '/vault/note/assets/note_other/other-pic.webp',
      ]))
      at(pending, 1).resolve(true)
      at(pending, 0).resolve(true)
      await expect(running).resolves.toEqual(paths)

      calls.length = 0
      pending.length = 0
      const again = noteAssetPathsSafeToDelete('/vault', 'note_aaaa0001', 'Mine', paths, reader)
      await vi.waitFor(() => expect(calls).toHaveLength(2))
      at(pending, 0).resolve(true)
      at(pending, 1).reject(Object.assign(new Error('EIO: stat failed'), { code: 'EIO' }))
      await expect(again).resolves.toEqual([paths[0]])
    } finally {
      Object.defineProperty(window, 'poutine', { configurable: true, value: previous })
    }
  })

  it('logs an index failure and deletes nothing (READ-2)', async () => {
    const readModel = { query: async () => { throw new Error('down') } }
    await expect(noteAssetPathsSafeToDelete('', 'note_aaaa0001', 'no image', ['/note/assets/note_aaaa0001/abc123-shot.webp'], readModel as never)).resolves.toEqual([])
    expect(logged).toContain('index.note_asset_refs_failed')
  })
})
