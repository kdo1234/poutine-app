import { lstat, mkdir, readFile, readlink, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'

import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoWriteLockDir, withRepoWriteLock } from './repoWriteLock'
import { cancelVaultBackup, copyVaultToNewFolder, runVaultBackup, VaultBackupCancelledError } from './vaultBackupCopy'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

async function withVault(run: (source: string, parent: string) => Promise<void>) {
  const parent = await temp.make('poutine-vault-copy-')
  try {
    await run(await plantVault(parent), parent)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
}

async function plantVault(parent: string) {
  const source = join(parent, 'Notes')
  await mkdir(join(source, 'note'), { recursive: true })
  await mkdir(join(source, '.git'), { recursive: true })
  await mkdir(join(source, '.poutine', 'sync'), { recursive: true })
  await mkdir(join(source, 'usage'), { recursive: true })
  await mkdir(join(source, 'cache'), { recursive: true })
  await mkdir(join(source, 'settings'), { recursive: true })
  await mkdir(join(source, 'logs-archive'), { recursive: true })
  await writeFile(join(source, 'note', 'a.md'), 'note\n')
  await writeFile(join(source, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  await writeFile(join(source, '.poutine', 'sync', 'conflict-inbox.json'), '{}\n')
  await writeFile(join(source, 'usage', 'local.txt'), 'usage\n')
  await writeFile(join(source, 'cache', 'x'), 'cache\n')
  await writeFile(join(source, 'settings', 'app-settings.json'), '{"theme":"dark"}\n')
  await writeFile(join(source, 'logs-archive', 'a.txt'), 'kept\n')
  await writeFile(join(source, 'note', 'draft.local-backup'), 'old\n')
  await writeFile(join(source, '.DS_Store'), 'store\n')
  await writeFile(join(source, 'note', '.gitattributes'), '* text\n')
  await symlink('a.md', join(source, 'note', 'link.md'))
  return source
}

async function listRelative(root: string): Promise<string[]> {
  const found: string[] = []
  async function walk(dir: string, prefix: string) {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      found.push(rel)
      if (entry.isDirectory() && !entry.isSymbolicLink()) await walk(join(dir, entry.name), rel)
    }
  }
  await walk(root, '')
  return found.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
}

describe('copyVaultToNewFolder', () => {
  it('copies the vault into a new folder and leaves out device-local paths', async () => {
    await withVault(async (source, parent) => {
      const destination = await copyVaultToNewFolder(source, parent, '260602-123456')

      expect(destination).toBe(join(parent, 'Notes backup 260602-123456'))
      expect(await listRelative(destination)).toEqual([
        '.git',
        '.git/HEAD',
        'logs-archive',
        'logs-archive/a.txt',
        'note',
        'note/a.md',
        'note/link.md',
        'settings',
        'settings/app-settings.json',
      ])
      expect(await readFile(join(destination, 'note', 'a.md'), 'utf8')).toBe('note\n')
      expect(await readFile(join(destination, '.git', 'HEAD'), 'utf8')).toBe('ref: refs/heads/main\n')
      expect(await readFile(join(destination, 'settings', 'app-settings.json'), 'utf8')).toBe('{"theme":"dark"}\n')
      const link = await lstat(join(destination, 'note', 'link.md'))
      expect(link.isSymbolicLink()).toBe(true)
      expect(await readlink(join(destination, 'note', 'link.md'))).toBe('a.md')
    })
  })

  // SY12: a LAN sync or an autocommit writing `.git` mid-copy would leave a torn repository in the backup.
  it('copies only while it holds the repo write lock: it waits for a live writer, and keeps every mtime', async () => {
    await withVault(async (source, parent) => {
      const written = new Date('2024-01-02T03:04:05Z')
      await utimes(join(source, 'note', 'a.md'), written, written)
      await utimes(join(source, '.git', 'HEAD'), written, written)
      let release = () => {}
      let writerHolds = () => {}
      const holding = new Promise<void>((resolve) => { writerHolds = resolve })
      const writer = withRepoWriteLock(source, () => new Promise<void>((resolve) => {
        release = resolve
        writerHolds()
      }))
      await holding
      let settled = false
      const copying = copyVaultToNewFolder(source, parent, '260602-123456').finally(() => { settled = true })
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(settled).toBe(false)
      expect(existsSync(join(parent, 'Notes backup 260602-123456'))).toBe(false)
      release()
      await writer
      const copied = await copying
      expect(copied).toBe(join(parent, 'Notes backup 260602-123456'))
      expect(existsSync(repoWriteLockDir(source))).toBe(false)
      for (const path of [['note', 'a.md'], ['.git', 'HEAD']]) {
        expect((await stat(join(copied, ...path))).mtimeMs).toBe(written.getTime())
      }
    })
  })

  it('writes a second backup in a new folder and leaves the first byte-identical', async () => {
    await withVault(async (source, parent) => {
      const first = await copyVaultToNewFolder(source, parent, '260602-123456')
      const firstListing = await listRelative(first)
      const firstNote = await readFile(join(first, 'note', 'a.md'))
      const firstTime = (await stat(join(first, 'note', 'a.md'))).mtimeMs

      await writeFile(join(source, 'note', 'a.md'), 'changed\n')
      const second = await copyVaultToNewFolder(source, parent, '260602-123456')

      expect(second).toBe(join(parent, 'Notes backup 260602-123456-2'))
      expect(await listRelative(first)).toEqual(firstListing)
      expect(await readFile(join(first, 'note', 'a.md'))).toEqual(firstNote)
      expect((await stat(join(first, 'note', 'a.md'))).mtimeMs).toBe(firstTime)
      expect(await readFile(join(second, 'note', 'a.md'), 'utf8')).toBe('changed\n')
      expect(await readFile(join(first, 'note', 'a.md'), 'utf8')).toBe('note\n')
    })
  })

  it('does not merge into a folder that already has that name', async () => {
    await withVault(async (source, parent) => {
      const occupied = join(parent, 'Notes backup 260602-123456')
      await mkdir(occupied)
      await writeFile(join(occupied, 'marker.txt'), 'keep\n')
      const occupiedTime = (await stat(join(occupied, 'marker.txt'))).mtimeMs

      const destination = await copyVaultToNewFolder(source, parent, '260602-123456')

      expect(destination).toBe(join(parent, 'Notes backup 260602-123456-2'))
      expect(await readdir(occupied)).toEqual(['marker.txt'])
      expect(await readFile(join(occupied, 'marker.txt'), 'utf8')).toBe('keep\n')
      expect((await stat(join(occupied, 'marker.txt'))).mtimeMs).toBe(occupiedTime)
      expect(await readFile(join(destination, 'note', 'a.md'), 'utf8')).toBe('note\n')
    })
  })

  it('refuses a destination inside the vault and writes nothing', async () => {
    await withVault(async (source) => {
      const inside = join(source, 'note')
      const before = await listRelative(source)

      await expect(copyVaultToNewFolder(source, inside, '260602-123456')).rejects.toThrow(/outside the vault/u)
      expect(await listRelative(source)).toEqual(before)
    })
  })

  it('reports the files and bytes it copies, ending on the whole copy (PF14)', async () => {
    await withVault(async (source, parent) => {
      const seen: Array<{ files: number; bytes: number }> = []
      let clock = 0
      const copied = await runVaultBackup(source, parent, '260602-123456', (progress) => seen.push(progress), () => (clock += 300))
      const files = (await listRelative(copied)).length
      expect(seen.at(-1)?.files).toBeGreaterThan(0)
      expect(seen.at(-1)?.files).toBeLessThanOrEqual(files)
      expect(seen.at(-1)?.bytes).toBeGreaterThan(0)
      expect(seen.map((progress) => progress.files)).toEqual([...seen.map((progress) => progress.files)].sort((a, b) => a - b))
    })
  })

  it('counts a symlink as no bytes: the progress never follows a link to its target', async () => {
    await withVault(async (source, parent) => {
      await writeFile(join(parent, 'outside.bin'), 'x'.repeat(50_000))
      await symlink(join(parent, 'outside.bin'), join(source, 'note', 'big-link.bin'))
      const seen: Array<{ files: number; bytes: number }> = []
      await runVaultBackup(source, parent, '260602-123456', (progress) => seen.push(progress), () => 1_000_000)
      expect(seen.at(-1)?.bytes).toBeLessThan(50_000)
    })
  })

  it('cancels a running backup and leaves no folder behind; a second backup while one runs is refused', async () => {
    await withVault(async (source, parent) => {
      const before = await readdir(parent)
      let cancelled = false
      const running = runVaultBackup(source, parent, '260602-123456', () => {
        if (!cancelled) cancelled = cancelVaultBackup()
      }, () => 1_000_000)
      await expect(runVaultBackup(source, parent, '260602-123457', () => {})).rejects.toThrow(/already running/u)
      await expect(running).rejects.toBeInstanceOf(VaultBackupCancelledError)
      expect(cancelled).toBe(true)
      expect(await readdir(parent)).toEqual(before)
      expect(cancelVaultBackup()).toBe(false)
    })
  })
})
