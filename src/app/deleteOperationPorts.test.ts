import { describe, expect, it, vi } from 'vitest'
import { appDeleteOperationPorts } from './deleteOperationPorts'

const api = vi.hoisted(() => ({
  listFiles: vi.fn(),
  listDirectory: vi.fn(),
  pathExists: vi.fn(),
  fileBatch: vi.fn(),
}))
vi.mock('../platform/platformApi', () => ({ platformApi: () => api, corePlatformApi: () => api }))

describe('appDeleteOperationPorts', () => {
  it('lists the trash folders from the trash directory alone, never the whole vault', async () => {
    api.listFiles.mockRejectedValue(new Error('the whole-vault listing must not be called'))
    api.listDirectory.mockResolvedValue([
      { name: '1000-a', directory: true },
      { name: '2000-b', directory: true },
      { name: 'stray.json', directory: false },
    ])
    const ports = appDeleteOperationPorts('/vault', async () => undefined)
    expect(await ports.listTrashFolders()).toEqual(['1000-a', '2000-b'])
    expect(api.listDirectory).toHaveBeenCalledWith('/vault', '.poutine/delete-undo')
    expect(api.listFiles).not.toHaveBeenCalled()
  })

  it('lists the held files of one folder, as their own paths, by one directory at a time, never the whole vault', async () => {
    api.listFiles.mockRejectedValue(new Error('the whole-vault listing must not be called'))
    const tree: Record<string, Array<{ name: string; directory: boolean }>> = {
      '.poutine/delete-undo/1000-a/moved': [{ name: 'note', directory: true }, { name: 'task', directory: true }],
      '.poutine/delete-undo/1000-a/moved/note': [{ name: 'note_a.md', directory: false }, { name: 'note_a.assets', directory: true }],
      '.poutine/delete-undo/1000-a/moved/note/note_a.assets': [{ name: 'pic.png', directory: false }],
      '.poutine/delete-undo/1000-a/moved/task': [{ name: 'task_b.toml', directory: false }],
    }
    api.listDirectory.mockImplementation(async (_root: string, path: string) => tree[path] ?? [])
    const ports = appDeleteOperationPorts('/vault', async () => undefined)
    expect(await ports.listHeldFiles('.poutine/delete-undo/1000-a')).toEqual(['note/note_a.assets/pic.png', 'note/note_a.md', 'task/task_b.toml'])
    expect(api.listDirectory).toHaveBeenCalledWith('/vault', '.poutine/delete-undo/1000-a/moved/note/note_a.assets')
    expect(api.listFiles).not.toHaveBeenCalled()
  })

  it('stops on a listing that answers every directory with another directory (the mobile e2e fixture sample froze boot)', async () => {
    api.listDirectory.mockResolvedValue([{ name: 'name-sample', directory: true }])
    const ports = appDeleteOperationPorts('/vault', async () => undefined)
    await expect(ports.listHeldFiles('.poutine/delete-undo/1000-a')).rejects.toThrow('nested too deeply')
    expect(api.listDirectory.mock.calls.length).toBeLessThan(100)
  })

  it('finds nothing held when the folder has no moved directory', async () => {
    api.listDirectory.mockResolvedValue([])
    const ports = appDeleteOperationPorts('/vault', async () => undefined)
    expect(await ports.listHeldFiles('.poutine/delete-undo/9-z')).toEqual([])
  })

  it('sends one batch to the platform queue and asks it whether a path exists', async () => {
    api.fileBatch.mockResolvedValue({ ok: true })
    api.pathExists.mockResolvedValue(true)
    const ports = appDeleteOperationPorts('/vault', async () => undefined)
    expect(await ports.batch([{ type: 'delete', path: 'note/note_a.md' }])).toEqual({ ok: true })
    expect(api.fileBatch).toHaveBeenCalledWith('/vault', [{ type: 'delete', path: 'note/note_a.md' }])
    expect(await ports.exists('note/note_a.md')).toBe(true)
    expect(api.pathExists).toHaveBeenCalledWith('/vault/note/note_a.md')
  })
})
