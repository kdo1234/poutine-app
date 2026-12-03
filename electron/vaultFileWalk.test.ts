import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'

import { join } from 'node:path'
import { slashPath } from '../src/domain/vaultPathIdentity'
import { describe, expect, it } from 'vitest'
import { listVaultDirectory, walkVaultFileEntries } from './vaultFileWalk'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

describe('walkVaultFileEntries (vault:listFiles, PF15)', () => {
  it('lists every file but .git, sorted once by code point, with its mtime', async () => {
    const root = await temp.make('poutine-walk-')
    try {
      await mkdir(join(root, 'note', 'deep'), { recursive: true })
      await mkdir(join(root, '.git'), { recursive: true })
      await mkdir(join(root, 'a b'), { recursive: true })
      for (const path of ['note/b.md', 'note/C.md', 'note/deep/x.md', '.git/HEAD', 'a b/z.md', 'a.md', 'Z.md']) await writeFile(join(root, path), 'x')
      const entries = await walkVaultFileEntries(root)
      expect(entries.map((entry) => slashPath(entry.path.slice(root.length + 1)))).toEqual(['Z.md', 'a b/z.md', 'a.md', 'note/C.md', 'note/b.md', 'note/deep/x.md'])
      expect(entries.every((entry) => !Number.isNaN(Date.parse(entry.updatedAt)))).toBe(true)
      expect(await walkVaultFileEntries(join(root, 'missing'))).toEqual([])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('listVaultDirectory (vault:listDirectory)', () => {
  it('lists one directory without recursing, .git or links, and refuses a path outside the vault or a linked directory', async () => {
    const root = await temp.make('poutine-dir-')
    const outside = await temp.make('poutine-dir-outside-')
    await mkdir(join(root, 'trash', 'b-folder', 'deep'), { recursive: true })
    await mkdir(join(root, 'trash', 'a-folder'), { recursive: true })
    await mkdir(join(root, '.git'), { recursive: true })
    await writeFile(join(root, 'trash', 'z.json'), 'x')
    await writeFile(join(root, 'trash', 'b-folder', 'deep', 'x.md'), 'x')
    await writeFile(join(outside, 'secret.md'), 'x')
    await symlink(outside, join(root, 'linked'))
    await symlink(outside, join(root, 'trash', 'link-inside'))
    expect(await listVaultDirectory(root, 'trash')).toEqual([
      { name: 'a-folder', directory: true },
      { name: 'b-folder', directory: true },
      { name: 'z.json', directory: false },
    ])
    expect((await listVaultDirectory(root, '')).map((entry) => entry.name)).toEqual(['trash'])
    expect(await listVaultDirectory(root, 'missing')).toEqual([])
    for (const path of ['../' + outside, '..', 'trash/../..', outside, '/etc', 'linked', 'linked/sub', '.git', 'x/.GIT']) {
      await expect(listVaultDirectory(root, path), path).rejects.toThrow()
    }
  })
})
