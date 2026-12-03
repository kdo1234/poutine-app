/**
 * Chaos / fault-injection cases for in-app saves (electron/vaultDurableWrite.ts,
 * used by main's vault:writeFile* / vault:writeBinaryFile handlers): kill -9 of
 * the saving process at seeded random points, a full disk (a real 4 MB APFS disk
 * image), a vault that turns read-only mid-session, and permission errors. After
 * each fault the file holds a complete version (old or new, never torn or empty),
 * no temp file is left for git to pick up, and saving works once the fault clears.
 */
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'

import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { itUnlessMissing, itOnOs } from '../src/test/skipPolicy'
import { chaosTestTimeout, forEachChaosSeed } from '../src/test/chaosTesting'
import { chaosCompleteVersion as completeVersion, chaosVersionText } from './chaos/chaosFiles'
import { removeStaleVaultTempFiles, vaultTempDirRelativePath, writeVaultFileDurably } from './vaultDurableWrite'
import { useTempDirs } from '../src/test/tempDirs'
import { at } from '../src/test/at';

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const repoRoot = resolve(__dirname, '..')
// Start jiti through node itself (process.execPath), not a package bin shebang shim. On the
// Children of shebang launches once sat launch-suspended for several seconds (a
// one-off macOS stall); an execPath launch avoids it.
const jiti = join(repoRoot, 'node_modules/jiti/lib/jiti-cli.mjs')
const cleanups: Array<() => void> = []

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.()
})

function tempVault(prefix = 'poutine-chaos-save-') {
  const root = temp.make(prefix)
  mkdirSync(join(root, 'note'), { recursive: true })
  cleanups.push(() => {
    try { chmodSync(join(root, 'note'), 0o755) } catch { /* gone */ }
    rmSync(root, { recursive: true, force: true })
  })
  return root
}

function tempFiles(root: string) {
  const dir = join(root, vaultTempDirRelativePath)
  return existsSync(dir) ? readdirSync(dir) : []
}

describe('kill -9 while saving (chaos)', () => {
  it('always leaves a complete old or new file, and the leftover temp file is cleaned up', async () => {
    await forEachChaosSeed('save.kill9', { seeds: [11, 12, 13] }, async (random) => {
      const root = tempVault()
      const files = ['note/a.md', 'note/b.md', 'task.toml']
      const bytes = random.int(512 * 1024, 3 * 1024 * 1024)
      for (const file of files) writeFileSync(join(root, file), chaosVersionText(0, bytes))
      const child = spawn(process.execPath, [jiti, join(__dirname, 'chaos/durableWriteChild.ts'), JSON.stringify({ vaultRoot: root, files, bytes })], { stdio: ['ignore', 'pipe', 'inherit'] })
      cleanups.push(() => { if (child.exitCode === null) child.kill('SIGKILL') })
      await new Promise<void>((done, fail) => {
        child.stdout.once('data', () => done())
        child.once('exit', (code) => fail(new Error(`child exited early (${code})`)))
      })
      await new Promise((done) => setTimeout(done, random.int(0, 250)))
      child.kill('SIGKILL')
      await new Promise((done) => child.once('exit', done))

      for (const file of files) {
        expect(completeVersion(readFileSync(join(root, file), 'utf8')), file).toEqual(expect.any(Number))
      }
      // The killed writer's temp files (if any) go; nothing else in .poutine/tmp is touched.
      await removeStaleVaultTempFiles(root)
      expect(tempFiles(root)).toEqual([])
      // Saving works again.
      await writeVaultFileDurably(join(root, at(files, 0)), chaosVersionText(99, 1000), { vaultRoot: root })
      expect(completeVersion(readFileSync(join(root, at(files, 0)), 'utf8'))).toBe(99)
    })
  }, chaosTestTimeout(120_000))

  it('a kill between the complete temp file and the rename keeps the old file', async () => {
    const root = tempVault()
    const target = join(root, 'note/a.md')
    writeFileSync(target, 'old\n')
    await expect(writeVaultFileDurably(target, 'new\n', {
      vaultRoot: root,
      beforeRename: () => { throw Object.assign(new Error('killed'), { code: 'ECHAOS' }) },
    })).rejects.toThrow('killed')
    expect(readFileSync(target, 'utf8')).toBe('old\n')
    expect(tempFiles(root)).toEqual([])
  })

  it('never removes a live writer\'s temp file', async () => {
    const root = tempVault()
    mkdirSync(join(root, vaultTempDirRelativePath), { recursive: true })
    const live = `.ptmp-${process.pid}-0123456789ab`
    const dead = '.ptmp-999999-0123456789ab'
    const foreign = 'notes.txt'
    for (const name of [live, dead, foreign]) writeFileSync(join(root, vaultTempDirRelativePath, name), 'x')
    expect(await removeStaleVaultTempFiles(root, (pid) => pid !== 999999)).toEqual([dead])
    expect(tempFiles(root).sort()).toEqual([live, foreign].sort())
  })
})

describe('file-system faults while saving (chaos)', () => {
  it('a read-only file refuses the save (EACCES) and stays read-only and unchanged', async () => {
    const root = tempVault()
    const target = join(root, 'note/a.md')
    writeFileSync(target, 'old\n')
    chmodSync(target, 0o444)
    await expect(writeVaultFileDurably(target, 'new\n', { vaultRoot: root })).rejects.toMatchObject({ code: expect.stringMatching(/^(EACCES|EPERM)$/u) })
    expect(readFileSync(target, 'utf8')).toBe('old\n')
    chmodSync(target, 0o640)
    await writeVaultFileDurably(target, 'new\n', { vaultRoot: root })
    expect(readFileSync(target, 'utf8')).toBe('new\n')
    if (process.platform !== 'win32') expect(statSync(target).mode & 0o777).toBe(0o640)
  })

  it('a vault turned read-only mid-session refuses the save, keeps the file, and saves once writable again', async () => {
    const root = tempVault()
    const target = join(root, 'note/a.md')
    await writeVaultFileDurably(target, 'v1\n', { vaultRoot: root })
    chmodSync(target, 0o444)
    chmodSync(join(root, 'note'), 0o555)
    await expect(writeVaultFileDurably(target, 'v2\n', { vaultRoot: root })).rejects.toMatchObject({ code: expect.stringMatching(/^(EACCES|EPERM)$/u) })
    expect(readFileSync(target, 'utf8')).toBe('v1\n')
    expect(tempFiles(root)).toEqual([])
    chmodSync(join(root, 'note'), 0o755)
    chmodSync(target, 0o644)
    await writeVaultFileDurably(target, 'v2\n', { vaultRoot: root })
    expect(readFileSync(target, 'utf8')).toBe('v2\n')
  })

  it('a writable file in a folder made read-only is still saved (in place, as before)', async () => {
    const root = tempVault()
    const target = join(root, 'note/a.md')
    await writeVaultFileDurably(target, 'v1\n', { vaultRoot: root })
    chmodSync(join(root, 'note'), 0o555)
    await writeVaultFileDurably(target, 'v2\n', { vaultRoot: root })
    expect(readFileSync(target, 'utf8')).toBe('v2\n')
    expect(tempFiles(root)).toEqual([])
  })

  it('a file deleted or renamed under the app is written again (not lost), a symlink is never written through (SEC-1)', async () => {
    const root = tempVault()
    const target = join(root, 'note/a.md')
    await writeVaultFileDurably(target, 'v1\n', { vaultRoot: root })
    rmSync(target)
    await writeVaultFileDurably(target, 'v2\n', { vaultRoot: root })
    expect(readFileSync(target, 'utf8')).toBe('v2\n')
    const real = join(root, 'real.md')
    writeFileSync(real, 'real\n')
    const link = join(root, 'note/link.md')
    symlinkSync(real, link)
    await expect(writeVaultFileDurably(link, 'through\n', { vaultRoot: root })).rejects.toThrow(/symbolic link/u)
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toBe('real\n')
  })

  // Linux mounts a 4 MB tmpfs in a private user and mount namespace, which needs no administrator.
  const userNamespaces = process.platform === 'linux' && spawnSync('/usr/bin/unshare', ['-rm', '/usr/bin/true']).status === 0
  const itWithUserNamespaces = process.platform === 'linux' ? itUnlessMissing(!userNamespaces && 'needs unprivileged user namespaces (unshare -rm)') : itOnOs(['linux'], 'a tmpfs in a user namespace')
  itWithUserNamespaces('a full disk (4 MB tmpfs) or a read-only volume refuses the save without emptying the file, and it saves once the fault clears', () => {
    const mount = temp.make('poutine-chaos-tmpfs-')
    const jiti = join(repoRoot, 'node_modules/jiti/lib/jiti-cli.mjs')
    const child = spawnSync('/usr/bin/unshare', ['-rm', process.execPath, jiti, join(repoRoot, 'electron/testFixtures/vaultDiskFaultsChild.ts'), mount], { cwd: repoRoot, encoding: 'utf8', timeout: 50_000 })
    expect(child.status, child.stderr).toBe(0)
    expect(JSON.parse(child.stdout.trim().split('\n').at(-1) ?? '{}')).toEqual({
      full: { refused: 'ENOSPC', version: 1, temps: [] },
      freed: { version: 2 },
      readOnly: { refused: 'EROFS', version: 2 },
      writable: { version: 3, temps: [] },
    })
  }, 60_000)

  const hdiutil = process.platform === 'darwin' && spawnSync('/usr/bin/which', ['hdiutil']).status === 0
  const itWithHdiutil = process.platform === 'darwin' ? itUnlessMissing(!hdiutil && 'needs hdiutil') : itOnOs(['darwin'], 'needs hdiutil (macOS)')
  itWithHdiutil('a full disk (4 MB APFS image) or a read-only volume refuses the save without emptying the file, and it saves once the fault clears', async () => {
    const base = temp.make('poutine-chaos-disk-')
    const image = join(base, 'full.dmg')
    const mount = join(base, 'mnt')
    mkdirSync(mount)
    const created = spawnSync('/usr/bin/hdiutil', ['create', '-size', '4m', '-fs', 'APFS', '-volname', 'poutinechaos', '-quiet', image], { encoding: 'utf8' })
    expect(created.status, created.stderr).toBe(0)
    const attached = spawnSync('/usr/bin/hdiutil', ['attach', '-nobrowse', '-noverify', '-noautoopen', '-mountpoint', mount, '-quiet', image], { encoding: 'utf8' })
    expect(attached.status, attached.stderr).toBe(0)
    cleanups.push(() => {
      spawnSync('/usr/bin/hdiutil', ['detach', mount, '-force', '-quiet'])
      rmSync(base, { recursive: true, force: true })
    })
    const root = join(mount, 'vault')
    mkdirSync(join(root, 'note'), { recursive: true })
    const target = join(root, 'note/a.md')
    const v1 = chaosVersionText(1, 256 * 1024)
    await writeVaultFileDurably(target, v1, { vaultRoot: root })
    // Fill the volume.
    const filler = join(mount, 'filler')
    spawnSync('/bin/dd', ['if=/dev/zero', `of=${filler}`, 'bs=64k'], { encoding: 'utf8' })

    const v2 = chaosVersionText(2, 512 * 1024)
    await expect(writeVaultFileDurably(target, v2, { vaultRoot: root })).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(completeVersion(readFileSync(target, 'utf8'))).toBe(1)
    expect(tempFiles(root)).toEqual([])

    rmSync(filler)
    await writeVaultFileDurably(target, v2, { vaultRoot: root })
    expect(completeVersion(readFileSync(target, 'utf8'))).toBe(2)

    // The volume comes back read-only (EROFS) mid-session, then writable again.
    expect(spawnSync('/usr/bin/hdiutil', ['detach', mount, '-quiet']).status).toBe(0)
    expect(spawnSync('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-noverify', '-noautoopen', '-mountpoint', mount, '-quiet', image]).status).toBe(0)
    await expect(writeVaultFileDurably(target, chaosVersionText(3, 1000), { vaultRoot: root })).rejects.toMatchObject({ code: 'EROFS' })
    expect(completeVersion(readFileSync(target, 'utf8'))).toBe(2)
    expect(spawnSync('/usr/bin/hdiutil', ['detach', mount, '-quiet']).status).toBe(0)
    expect(spawnSync('/usr/bin/hdiutil', ['attach', '-nobrowse', '-noverify', '-noautoopen', '-mountpoint', mount, '-quiet', image]).status).toBe(0)
    await writeVaultFileDurably(target, chaosVersionText(3, 1000), { vaultRoot: root })
    expect(completeVersion(readFileSync(target, 'utf8'))).toBe(3)
    expect(tempFiles(root)).toEqual([])
  }, 60_000)
})
