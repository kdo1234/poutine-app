import { afterEach, describe, expect, it, vi } from 'vitest'
import { discardPanelDraftsDeps } from '../test/discardPanelDraftsDeps'
import { discardWorkspacePanelDrafts, type DiscardWorkspacePanelDraftsDeps } from './discardWorkspacePanelDrafts'
import { copyNoteAssets, noteAssetMovesForBody } from './noteAssetCopy'
import { discardDraftCreatedFiles, forgetDraftCreatedFiles, noteDraftAssetFiles, recordNoteDraftAssetFiles } from './noteDraftAssets'
import { vaultWriteCoordinatorFor } from '../services/vaultWriteCoordinatorRegistry'

type Files = Map<string, Uint8Array | string>

function installFiles(initial: Record<string, number[] | string>, options: { unreadable?: (path: string) => boolean } = {}) {
  const files: Files = new Map(Object.entries(initial).map(([path, value]) => [path, typeof value === 'string' ? value : new Uint8Array(value)]))
  const missing = (path: string) => Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' })
  const read = (path: string) => {
    if (options.unreadable?.(path)) throw Object.assign(new Error(`EACCES: permission denied, open '${path}'`), { code: 'EACCES' })
    const value = files.get(path)
    if (value === undefined) throw missing(path)
    return value
  }
  const api = {
    readFile: vi.fn(async (path: string) => {
      const value = read(path)
      return typeof value === 'string' ? value : new TextDecoder().decode(value)
    }),
    readBinaryFile: vi.fn(async (path: string) => {
      const value = read(path)
      return typeof value === 'string' ? new TextEncoder().encode(value) : value
    }),
    writeBinaryFile: vi.fn(async (path: string, bytes: Uint8Array) => {
      files.set(path, new Uint8Array(bytes))
      return { ok: true as const }
    }),
    deleteFile: vi.fn(async (path: string) => {
      files.delete(path)
      return { ok: true as const }
    }),
  }
  Object.defineProperty(window, 'poutine', { configurable: true, value: api })
  return { files, api }
}

function deps(overrides: Partial<DiscardWorkspacePanelDraftsDeps> = {}): DiscardWorkspacePanelDraftsDeps {
  return discardPanelDraftsDeps({ isWorkspaceObjectPersisted: vi.fn(() => false), ...overrides })
}

/** Every job the vault's write coordinator was asked for so far has run. */
const settled = (root: string) => vaultWriteCoordinatorFor(root).runJob(root, async () => undefined)

const body = '[![Image](abc-shot_thumb.webp)](abc-shot.webp)'
const sourceFiles = {
  '/vault/note/note_src.md': '---\nid: note_src\n---\n' + body,
  '/vault/note/assets/note_src/abc-shot_thumb.webp': [1],
  '/vault/note/assets/note_src/abc-shot.webp': [2],
}

describe('an unsaved note draft\'s images (noteDraftAssets)', () => {
  afterEach(() => {
    for (const id of ['note_clone', 'note_new', 'note_saved']) forgetDraftCreatedFiles(id)
    Reflect.deleteProperty(window, 'poutine')
  })

  it('a clone that is never saved takes the images copied for it when its panel closes; the source keeps its own', async () => {
    const { files } = installFiles({ ...sourceFiles, '/vault/note/assets/note_clone/kept-by-someone.png': [9] })
    await copyNoteAssets('/vault', noteAssetMovesForBody(body, 'note_src', 'note_clone'))
    expect(files.has('/vault/note/assets/note_clone/abc-shot.webp')).toBe(true)

    discardWorkspacePanelDrafts([{ id: 'note:note_clone', vaultId: 'vault_test', type: 'note', noteId: 'note_clone' }], deps())
    await settled('/vault')

    expect(files.has('/vault/note/assets/note_clone/abc-shot_thumb.webp')).toBe(false)
    expect(files.has('/vault/note/assets/note_clone/abc-shot.webp')).toBe(false)
    // Only what the draft created: a file it found there stays, and the source's copies stay.
    expect(files.has('/vault/note/assets/note_clone/kept-by-someone.png')).toBe(true)
    expect(files.has('/vault/note/assets/note_src/abc-shot.webp')).toBe(true)
    expect(noteDraftAssetFiles('note_clone')).toEqual([])
  })

  it('a new draft\'s pasted images go when it is discarded unsaved', async () => {
    const { files } = installFiles({ '/vault/note/assets/note_new/r1-paste.webp': [1], '/vault/note/assets/note_new/r1-paste_thumb.webp': [2] })
    // What saveCompressedNoteImage records after writing the pasted image's two files.
    recordNoteDraftAssetFiles('/vault', 'note_new', ['/vault/note/assets/note_new/r1-paste.webp', '/vault/note/assets/note_new/r1-paste_thumb.webp'])
    discardWorkspacePanelDrafts([{ id: 'note:note_new', vaultId: 'vault_test', type: 'note', noteId: 'note_new' }], deps())
    await settled('/vault')
    expect([...files.keys()]).toEqual([])
  })

  it('a note whose file is on disk keeps its images even when the window thinks it unsaved (unknown persistence)', async () => {
    const { files } = installFiles({ '/vault/note/note_saved.md': 'saved', '/vault/note/assets/note_saved/r2-x.webp': [1] })
    recordNoteDraftAssetFiles('/vault', 'note_saved', ['/vault/note/assets/note_saved/r2-x.webp'])
    expect(await discardDraftCreatedFiles('note_saved')).toEqual({ status: 'kept', reason: 'saved' })
    expect(files.has('/vault/note/assets/note_saved/r2-x.webp')).toBe(true)
  })

  it('keeps the images when the note\'s file can\'t be read (READ-2)', async () => {
    const { files, api } = installFiles({ '/vault/note/assets/note_new/r3-x.webp': [1] }, { unreadable: (path) => path.endsWith('/note_new.md') })
    recordNoteDraftAssetFiles('/vault', 'note_new', ['/vault/note/assets/note_new/r3-x.webp'])
    expect(await discardDraftCreatedFiles('note_new')).toEqual({ status: 'kept', reason: 'unknown' })
    expect(files.has('/vault/note/assets/note_new/r3-x.webp')).toBe(true)
    expect(api.deleteFile).not.toHaveBeenCalled()
  })

  it('a saved panel closing deletes nothing', async () => {
    const { api } = installFiles({ '/vault/note/assets/note_saved/r4-x.webp': [1] })
    recordNoteDraftAssetFiles('/vault', 'note_saved', ['/vault/note/assets/note_saved/r4-x.webp'])
    discardWorkspacePanelDrafts([{ id: 'note:note_saved', vaultId: 'vault_test', type: 'note', noteId: 'note_saved' }], deps({ isWorkspaceObjectPersisted: vi.fn(() => true) }))
    await settled('/vault')
    expect(api.deleteFile).not.toHaveBeenCalled()
  })
})
