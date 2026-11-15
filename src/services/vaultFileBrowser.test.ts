import { afterEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import { buildVaultFileTree, listVaultFiles, relativeVaultPath } from './vaultFileBrowser'
import { testPlatformApi } from '../test/testPlatformApi'
import { at } from '../test/at';

describe('vaultFileBrowser', () => {
  afterEach(() => {
    initPlatformApi(null as never)
  })

  it('normalizes absolute vault paths into relative display paths', async () => {
    initPlatformApi(testPlatformApi({
      listFiles: vi.fn(async () => [
        { path: '/vault/task/task_alpha.toml', updatedAt: '2026-05-31T10:00:00.000Z' },
        { path: '/vault/.poutine/index.sqlite', updatedAt: '2026-05-31T11:00:00.000Z' },
      ]),
    }))

    await expect(listVaultFiles('/vault')).resolves.toEqual([
      { path: '/vault/.poutine/index.sqlite', relativePath: '.poutine/index.sqlite', name: 'index.sqlite', updatedAt: '2026-05-31T11:00:00.000Z' },
      { path: '/vault/task/task_alpha.toml', relativePath: 'task/task_alpha.toml', name: 'task_alpha.toml', updatedAt: '2026-05-31T10:00:00.000Z' },
    ])
  })

  it('builds a sorted directory tree', () => {
    const tree = buildVaultFileTree([
      { path: '/vault/task/b.toml', relativePath: 'task/b.toml', name: 'b.toml', updatedAt: '' },
      { path: '/vault/note/a.md', relativePath: 'note/a.md', name: 'a.md', updatedAt: '' },
    ])

    expect(tree.directories.map((directory) => directory.name)).toEqual(['note', 'task'])
    expect(at(tree.directories, 0).files.map((file) => file.name)).toEqual(['a.md'])
  })

  it('leaves relative paths relative', () => {
    expect(relativeVaultPath('/vault', 'settings/app.toml')).toBe('settings/app.toml')
  })

  it('treats iOS /private vault paths as aliases of the visible vault root', () => {
    expect(relativeVaultPath('/var/mobile/Containers/Data/Application/app/Sources/PoutineVault', '/private/var/mobile/Containers/Data/Application/app/Sources/PoutineVault/task/task_alpha.toml')).toBe('task/task_alpha.toml')
    expect(relativeVaultPath('/private/var/mobile/Containers/Data/Application/app/Sources/PoutineVault', '/var/mobile/Containers/Data/Application/app/Sources/PoutineVault/task/task_alpha.toml')).toBe('task/task_alpha.toml')
  })
})
