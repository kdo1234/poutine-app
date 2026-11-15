import { mkdir, rm, stat, writeFile } from 'node:fs/promises'

import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createVaultCreator, iCloudDocumentsPath, resolveNewVaultPath, type VaultCreatorDeps } from './vaultCreate'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

/** A creator over `documents` that confirms every folder, picks none, and records its grants. */
function creatorFor(documents: string, deps: Partial<VaultCreatorDeps> = {}) {
  const allowVaultRoot = vi.fn()
  const creator = createVaultCreator({ documentsPath: () => documents, homePath: () => documents, exists: () => false, chooseParentFolder: vi.fn(async () => null), confirmParentFolder: async () => true, allowVaultRoot, ...deps })
  return { creator, allowVaultRoot }
}

async function tempDocuments() {
  const dir = await temp.make('poutine-vault-create-')
  tempDirs.push(dir)
  return dir
}

describe('desktop vault creation', () => {
  it('proposes Documents/Poutine and never reuses a non-empty folder', async () => {
    const documents = await tempDocuments()
    expect(await resolveNewVaultPath(documents)).toBe(join(documents, 'Poutine'))

    await mkdir(join(documents, 'Poutine'))
    // An existing empty folder is reused.
    expect(await resolveNewVaultPath(documents)).toBe(join(documents, 'Poutine'))

    await writeFile(join(documents, 'Poutine', 'notes.txt'), 'someone else')
    expect(await resolveNewVaultPath(documents)).toBe(join(documents, 'Poutine 2'))
  })

  it.each([
    ['Documents', false],
    ['the home folder, saying why, when iCloud syncs Documents (IN9)', true],
  ])('creates the default vault folder in %s and grants it as a vault root', async (_where, iCloud) => {
    const home = await tempDocuments()
    const documents = join(home, 'Documents')
    const parent = iCloud ? home : documents
    const { creator, allowVaultRoot } = creatorFor(documents, { homePath: () => home, exists: (path) => iCloud && path === iCloudDocumentsPath(home) })

    expect(await creator.defaultNewVaultLocation()).toEqual({ path: join(parent, 'Poutine'), why: iCloud ? 'icloud-documents' : null })
    const result = await creator.createVault({ location: 'default' })

    expect(result).toEqual({ ok: true, path: join(parent, 'Poutine') })
    expect((await stat(join(parent, 'Poutine'))).isDirectory()).toBe(true)
    expect(allowVaultRoot).toHaveBeenCalledWith(join(parent, 'Poutine'))
  })

  it('creates the vault inside a user-chosen folder and reports cancel', async () => {
    const documents = await tempDocuments()
    const chosen = join(documents, 'Elsewhere')
    await mkdir(chosen)
    const chooseParentFolder = vi.fn(async (): Promise<string | null> => chosen)
    const { creator, allowVaultRoot } = creatorFor(documents, { chooseParentFolder })

    expect(await creator.createVault({ location: 'choose' })).toEqual({ ok: true, path: join(chosen, 'Poutine') })
    expect(chooseParentFolder).toHaveBeenCalledWith(documents)

    chooseParentFolder.mockResolvedValueOnce(null)
    expect(await creator.createVault({ location: 'choose' })).toEqual({ ok: false, reason: 'cancelled' })
    expect(allowVaultRoot).toHaveBeenCalledTimes(1)
  })

  it('ignores renderer-supplied paths (only default or a user-picked folder)', async () => {
    const documents = await tempDocuments()
    const { creator, allowVaultRoot } = creatorFor(documents)

    const result = await creator.createVault({ location: 'default', path: '/etc/evil' } as never)
    expect(result).toEqual({ ok: true, path: join(documents, 'Poutine') })
    expect(allowVaultRoot).not.toHaveBeenCalledWith('/etc/evil')
  })

  it('asks before making a vault in a cloud folder, the default Documents folder too, and makes nothing on Cancel', async () => {
    const documents = await tempDocuments()
    const confirmParentFolder = vi.fn(async () => false)
    const { creator, allowVaultRoot } = creatorFor(documents, { chooseParentFolder: vi.fn(async () => documents), confirmParentFolder })

    expect(await creator.createVault({ location: 'default' })).toEqual({ ok: false, reason: 'cancelled' })
    expect(await creator.createVault({ location: 'choose' })).toEqual({ ok: false, reason: 'cancelled' })
    expect(confirmParentFolder.mock.calls).toEqual([[documents], [documents]])
    expect(allowVaultRoot).not.toHaveBeenCalled()
    await expect(stat(join(documents, 'Poutine'))).rejects.toThrow()
  })
})
