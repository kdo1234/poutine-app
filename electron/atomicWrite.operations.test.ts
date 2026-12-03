/**
 * The file-system owner's operations other than the fault paths in atomicWrite.test.ts: what each
 * one writes, moves, removes or refuses, on a real temp folder. The fs-owner mutation module
 * (scripts/mutation/modules.mjs) measures these.
 */
import { accessSync, chmodSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, readSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { useTempDirs } from '../src/test/tempDirs'
import {
  FsError,
  MoveUnfinishedError,
  UntrustedPathError,
  appendBytesSync,
  appendLineSync,
  atomicTempWriterPid,
  copyFilteredTree,
  copyPathSync,
  createExclusiveSync,
  directoryKeepsFileModes,
  ensureDirectoryInsideVault,
  ensureParentInsideVault,
  installFileWriterForTests,
  installFsyncForTests,
  installHardLinkForTests,
  installAccessForTests,
  installRenameForTests,
  movePathNoReplaceSync,
  openReadNoFollowSync,
  openAtomicWriteHandle,
  publishExistingSync,
  removeEmptyDirectoriesSync,
  removePathIfPresent,
  removePathIfPresentSync,
  removePathSync,
  removeTree,
  removeTreeSync,
  renamePath,
  renamePathSync,
  setPathMode,
  setPathModeSync,
  touchPathMtimeSync,
  vaultFolderAvailability,
  vaultFolderMissing,
  vaultFolderMissingError,
  writeFileAtomic,
  writeFileAtomicSync,
} from './atomicWrite'
import { hostPlatform } from './platform/host'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-owner-ops-')

const errno = (code: string) => Object.assign(new Error(`${code}: failed`), { code })
const mode = (path: string) => statSync(path).mode & 0o777
/** Windows keeps only the read-only attribute, so a writable file reports 0666 and a read-only file reports 0444. */
const modesStick = hostPlatform() !== 'win32'
function expectMode(path: string, unixMode: number) {
  const actual = mode(path)
  expect(actual).toBe(modesStick ? unixMode : ((unixMode & 0o222) !== 0 ? 0o666 : 0o444))
}
/** Unix directory modes deny write. On Windows they do not, so a chmod cannot stage that failure. */
function directoryWriteDenied(dir: string): boolean {
  try {
    accessSync(dir, constants.W_OK)
    return false
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'EACCES' || code === 'EPERM'
  }
}
const tempFiles = (dir: string) => readdirSync(dir).filter((name) => name.startsWith('.ptmp-'))

afterEach(() => {
  installRenameForTests(null)
  installAccessForTests(null)
  installHardLinkForTests(null)
  installFsyncForTests(null)
  installFileWriterForTests(null)
})

/** Records what each fsync lands on, without syncing. */
function watchFsyncs() {
  const seen: ('file' | 'dir')[] = []
  installFsyncForTests((fd) => { seen.push(fstatSync(fd).isDirectory() ? 'dir' : 'file') })
  return seen
}

/** An existing file in a folder that cannot be written, with a writable staging folder beside it. */
function unwritableParent(root: string) {
  mkdirSync(join(root, 'ro'))
  const dir = join(root, 'ro')
  const target = join(dir, 'a.md')
  writeFileSync(target, 'old\n')
  chmodSync(dir, 0o500)
  if (!directoryWriteDenied(dir)) {
    installAccessForTests((checked, bits) => {
      if (checked === dir && ((bits ?? 0) & constants.W_OK) !== 0) throw errno('EACCES')
    })
  }
  return {
    target,
    staging: { root, relativePath: 'stage' },
    unlock: () => {
      chmodSync(dir, 0o700)
      installAccessForTests(null)
    },
  }
}

// Both writers share their options, so each case runs against both.
const writers = [
  ['writeFileAtomicSync', async (...args: Parameters<typeof writeFileAtomicSync>) => writeFileAtomicSync(...args)],
  ['writeFileAtomic', (...args: Parameters<typeof writeFileAtomic>) => writeFileAtomic(...args)],
] as const

describe.each(writers)('%s options', (_name, write) => {
  it('publishes the bytes at mode 0600 by default, and at the mode asked for, with no temp file left', async () => {
    const root = temp.make()
    await write(join(root, 'a.md'), 'text\n')
    await write(join(root, 'b.md'), Buffer.from('bytes\n'), { mode: 0o640 })
    expect(readFileSync(join(root, 'a.md'), 'utf8')).toBe('text\n')
    expect(readFileSync(join(root, 'b.md'), 'utf8')).toBe('bytes\n')
    expectMode(join(root, 'a.md'), 0o600)
    expectMode(join(root, 'b.md'), 0o640)
    expect(tempFiles(root)).toEqual([])
  })

  it('creates missing parents unless createParents is false', async () => {
    const root = temp.make()
    await write(join(root, 'x/y/a.md'), 'made\n')
    expect(readFileSync(join(root, 'x/y/a.md'), 'utf8')).toBe('made\n')
    await expect(write(join(root, 'no/b.md'), 'x', { createParents: false })).rejects.toMatchObject({ code: 'ENOENT', kind: 'notFound' })
    expect(existsSync(join(root, 'no'))).toBe(false)
  })

  it('keeps the existing mode with preserveMode, and uses the requested mode for a new file', async () => {
    const root = temp.make()
    const target = join(root, 'a.md')
    writeFileSync(target, 'old\n')
    chmodSync(target, 0o640)
    await write(target, 'new\n', { preserveMode: true, mode: 0o600 })
    expectMode(target, 0o640)
    await write(join(root, 'fresh.md'), 'new\n', { preserveMode: true, mode: 0o644 })
    expectMode(join(root, 'fresh.md'), 0o644)
    await write(target, 'again\n', { mode: 0o600 })
    expectMode(target, 0o600)
  })

  it('refuses a directory at the destination and a symlink at the destination', async () => {
    const root = temp.make()
    mkdirSync(join(root, 'dir'))
    await expect(write(join(root, 'dir'), 'x')).rejects.toMatchObject({ code: 'EISDIR', kind: 'io' })
    writeFileSync(join(root, 'real.md'), 'real\n')
    symlinkSync(join(root, 'real.md'), join(root, 'link.md'))
    await expect(write(join(root, 'link.md'), 'x')).rejects.toBeInstanceOf(UntrustedPathError)
    expect(readFileSync(join(root, 'real.md'), 'utf8')).toBe('real\n')
  })

  it('an exclusive write fails on a taken name and publishes on a free one', async () => {
    const root = temp.make()
    writeFileSync(join(root, 'taken.md'), 'old\n')
    await expect(write(join(root, 'taken.md'), 'x', { exclusive: true })).rejects.toMatchObject({ code: 'EEXIST', kind: 'exists' })
    expect(readFileSync(join(root, 'taken.md'), 'utf8')).toBe('old\n')
    await write(join(root, 'free.md'), 'new\n', { exclusive: true, mode: 0o644 })
    expect(readFileSync(join(root, 'free.md'), 'utf8')).toBe('new\n')
    expect(tempFiles(root)).toEqual([])
  })

  it('requireWritableTarget refuses a read-only file and allows a writable one', async () => {
    const root = temp.make()
    const target = join(root, 'a.md')
    writeFileSync(target, 'old\n')
    chmodSync(target, 0o400)
    await expect(write(target, 'x', { requireWritableTarget: true })).rejects.toMatchObject({ code: modesStick ? 'EACCES' : 'EPERM', kind: 'permission' })
    chmodSync(target, 0o600)
    await write(target, 'new\n', { requireWritableTarget: true })
    expect(readFileSync(target, 'utf8')).toBe('new\n')
  })

  it('follow: inVault needs a root, writes through a link that stays inside, and refuses one that leaves', async () => {
    const outside = temp.make()
    const root = temp.make()
    writeFileSync(join(root, 'real.md'), 'old\n')
    symlinkSync(join(root, 'real.md'), join(root, 'inside.md'))
    writeFileSync(join(outside, 'target.md'), 'outside\n')
    symlinkSync(join(outside, 'target.md'), join(root, 'leaving.md'))
    symlinkSync(join(outside, 'gone.md'), join(root, 'dangling.md'))
    await expect(write(join(root, 'inside.md'), 'x', { follow: 'inVault' })).rejects.toThrow('requires a root')
    await write(join(root, 'inside.md'), 'through\n', { follow: 'inVault', root })
    expect(readFileSync(join(root, 'real.md'), 'utf8')).toBe('through\n')
    expect(lstatSync(join(root, 'inside.md')).isSymbolicLink()).toBe(true)
    await expect(write(join(root, 'leaving.md'), 'x', { follow: 'inVault', root })).rejects.toThrow('out of the vault')
    expect(readFileSync(join(outside, 'target.md'), 'utf8')).toBe('outside\n')
    await expect(write(join(root, 'dangling.md'), 'x', { follow: 'inVault', root })).rejects.toBeInstanceOf(UntrustedPathError)
    expect(existsSync(join(outside, 'gone.md'))).toBe(false)
    await write(join(root, 'not/yet/new.md'), 'new\n', { follow: 'inVault', root })
    expect(readFileSync(join(root, 'not/yet/new.md'), 'utf8')).toBe('new\n')
    await expect(write(join(outside, 'other.md'), 'x', { follow: 'inVault', root })).rejects.toThrow('out of the vault')
    expect(existsSync(join(outside, 'other.md'))).toBe(false)
  })

  it('stages the temp file in tempDirectory, and falls back to a sibling when that folder cannot be made', async () => {
    const root = temp.make()
    const seen: string[] = []
    const beforeRename = (path: string) => { seen.push(path) }
    await write(join(root, 'a.md'), 'staged\n', { tempDirectory: { root, relativePath: '.poutine/tmp' }, beforeRename })
    expect(seen[0]?.startsWith(resolve(root, '.poutine/tmp'))).toBe(true)
    expect(readFileSync(join(root, 'a.md'), 'utf8')).toBe('staged\n')
    await write(join(root, 'b.md'), 'sibling\n', { tempDirectory: { root, relativePath: '../outside' }, beforeRename })
    expect(seen[1]?.startsWith(`${resolve(root)}${sep}.ptmp-`)).toBe(true)
    expect(readFileSync(join(root, 'b.md'), 'utf8')).toBe('sibling\n')
  })

  it('an EXDEV from a staged temp folder retries beside the destination; without one it fails', async () => {
    const root = temp.make()
    const seen: string[] = []
    let failed = false
    const realRename = (from: string, to: string) => {
      seen.push(from)
      if (!failed) {
        failed = true
        throw errno('EXDEV')
      }
      publishExistingSync(from, to)
    }
    installRenameForTests(realRename)
    await write(join(root, 'a.md'), 'moved\n', { tempDirectory: { root, relativePath: '.poutine/tmp' } })
    expect(seen).toHaveLength(2)
    expect(seen[0]?.startsWith(resolve(root, '.poutine/tmp'))).toBe(true)
    expect(seen[1]?.startsWith(`${resolve(root)}${sep}.ptmp-`)).toBe(true)
    expect(readFileSync(join(root, 'a.md'), 'utf8')).toBe('moved\n')
    expect(tempFiles(root)).toEqual([])
    expect(readdirSync(join(root, '.poutine/tmp'))).toEqual([])
    installRenameForTests(() => { throw errno('EXDEV') })
    await expect(write(join(root, 'b.md'), 'x')).rejects.toMatchObject({ code: 'EXDEV', kind: 'io' })
  })

  it('writes in place only when the rename is refused and the parent cannot be written', async () => {
    const root = temp.make()
    const target = join(root, 'a.md')
    writeFileSync(target, 'old\n')
    installRenameForTests(() => { throw errno('EACCES') })
    // The parent is writable, so an EACCES is not this case: the file keeps its bytes.
    await expect(write(target, 'x\n', { inPlaceWhenParentUnwritable: true })).rejects.toMatchObject({ code: 'EACCES' })
    expect(readFileSync(target, 'utf8')).toBe('old\n')
    // The option off, with a parent that cannot be written.
    chmodSync(root, 0o500)
    try {
      await expect(write(target, 'x\n')).rejects.toMatchObject({ kind: 'permission' })
      expect(readFileSync(target, 'utf8')).toBe('old\n')
    } finally {
      chmodSync(root, 0o700)
    }
  })

  it('a beforeRename that throws keeps the old file and removes the temp file', async () => {
    const root = temp.make()
    const target = join(root, 'a.md')
    writeFileSync(target, 'old\n')
    const refuse = () => { throw errno('ENOSPC') }
    await expect(write(target, 'x', { beforeRename: refuse })).rejects.toMatchObject({ code: 'ENOSPC', kind: 'noSpace' })
    expect(readFileSync(target, 'utf8')).toBe('old\n')
    expect(tempFiles(root)).toEqual([])
  })
})

describe.each(writers)('%s durability and races', (_name, write) => {
  it.each([
    [undefined, ['file', 'dir']],
    [true, ['file', 'dir']],
    [false, ['dir']],
  ] as const)('with fsync %s it syncs %j, in that order', async (fsync, expected) => {
    const root = temp.make()
    const seen = watchFsyncs()
    await write(join(root, 'a.md'), 'x', fsync === undefined ? {} : { fsync })
    expect(seen).toEqual(expected)
  })

  it('writes every byte of a multi-byte string and of a buffer', async () => {
    const root = temp.make()
    await write(join(root, 'a.md'), 'é—\n')
    expect(readFileSync(join(root, 'a.md'), 'utf8')).toBe('é—\n')
    await write(join(root, 'b.bin'), Buffer.from([0xff, 0x00, 0xfe]))
    expect([...readFileSync(join(root, 'b.bin'))]).toEqual([0xff, 0x00, 0xfe])
  })

  it('preserveMode sets a mode the umask would have cut; without it the umask applies', async () => {
    const root = temp.make()
    const target = join(root, 'a.md')
    writeFileSync(target, 'old\n')
    chmodSync(target, 0o666)
    await write(target, 'new\n', { preserveMode: true })
    expectMode(target, 0o666)
    await write(join(root, 'b.md'), 'x', { mode: 0o666 })
    expectMode(join(root, 'b.md'), 0o666 & ~process.umask())
  })

  it('only EXDEV retries beside the destination, and the retry keeps the options', async () => {
    const root = temp.make()
    let calls = 0
    installRenameForTests(() => {
      calls += 1
      throw errno('EIO')
    })
    const staging = { root, relativePath: 'stage' }
    await expect(write(join(root, 'a.md'), 'x', { tempDirectory: staging })).rejects.toMatchObject({ code: 'EIO' })
    expect(calls).toBe(1)
    let first = true
    installRenameForTests((from, to) => {
      if (first) {
        first = false
        throw errno('EXDEV')
      }
      publishExistingSync(from, to)
    })
    await write(join(root, 'b.md'), 'x', { tempDirectory: staging, mode: 0o640 })
    expectMode(join(root, 'b.md'), 0o640)
  })

  it('a read-only target is replaced unless requireWritableTarget says otherwise', async () => {
    const root = temp.make()
    const target = join(root, 'a.md')
    writeFileSync(target, 'old\n')
    chmodSync(target, 0o400)
    await write(target, 'new\n')
    expect(readFileSync(target, 'utf8')).toBe('new\n')
  })

  it('an exclusive write refuses a name taken while it was writing, and leaves that file', async () => {
    const root = temp.make()
    const target = join(root, 'a.md')
    const beforeRename = () => writeFileSync(target, 'theirs\n')
    await expect(write(target, 'mine\n', { exclusive: true, beforeRename })).rejects.toMatchObject({ code: 'EEXIST', kind: 'exists' })
    expect(readFileSync(target, 'utf8')).toBe('theirs\n')
    expect(tempFiles(root)).toEqual([])
  })

  it('a link planted while it was writing is refused, and its target is left alone', async () => {
    const root = temp.make()
    const target = join(root, 'a.md')
    writeFileSync(join(root, 'real.md'), 'real\n')
    const beforeRename = () => symlinkSync(join(root, 'real.md'), target)
    await expect(write(target, 'x', { beforeRename })).rejects.toBeInstanceOf(UntrustedPathError)
    expect(lstatSync(target).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(root, 'real.md'), 'utf8')).toBe('real\n')
  })

  it.each(['ENOTSUP', 'EOPNOTSUPP', 'EPERM'])('an exclusive write on a volume whose hard link says %s claims the name instead', async (code) => {
    const root = temp.make()
    installHardLinkForTests(() => { throw errno(code) })
    const seen = watchFsyncs()
    await write(join(root, 'a.md'), 'é\n', { exclusive: true })
    expect(readFileSync(join(root, 'a.md'), 'utf8')).toBe('é\n')
    expect(tempFiles(root)).toEqual([])
    expect(seen.at(-1)).toBe('dir')
    const beforeRename = () => writeFileSync(join(root, 'b.md'), 'theirs\n')
    await expect(write(join(root, 'b.md'), 'x', { exclusive: true, beforeRename })).rejects.toMatchObject({ code: 'EEXIST' })
    expect(readFileSync(join(root, 'b.md'), 'utf8')).toBe('theirs\n')
  })

  it('an exclusive write whose hard link fails any other way reports it and publishes nothing', async () => {
    const root = temp.make()
    installHardLinkForTests(() => { throw errno('EIO') })
    await expect(write(join(root, 'a.md'), 'x', { exclusive: true })).rejects.toMatchObject({ code: 'EIO' })
    expect(existsSync(join(root, 'a.md'))).toBe(false)
    expect(tempFiles(root)).toEqual([])
  })

  it.each([
    ['ENOSPC', 'noSpace'],
    ['EDQUOT', 'noSpace'],
    ['EACCES', 'permission'],
    ['EPERM', 'permission'],
    ['EROFS', 'permission'],
    ['EEXIST', 'exists'],
    ['ENOENT', 'notFound'],
    ['EIO', 'io'],
  ])('reports %s as %s', async (code, kind) => {
    const root = temp.make()
    const beforeRename = () => { throw errno(code) }
    await expect(write(join(root, 'a.md'), 'x', { beforeRename })).rejects.toMatchObject({ name: 'FsError', code, kind })
  })

  it('an error with no code goes through unchanged', async () => {
    const root = temp.make()
    const plain = new Error('no code')
    const beforeRename = () => { throw plain }
    await expect(write(join(root, 'a.md'), 'x', { beforeRename })).rejects.toBe(plain)
  })

  describe('when the rename is refused and the parent cannot be written', () => {
    it.each(['EACCES', 'EPERM'])('%s writes in place with inPlaceWhenParentUnwritable, and removes the temp file', async (code) => {
      const root = temp.make()
      const { target, staging, unlock } = unwritableParent(root)
      installRenameForTests(() => { throw errno(code) })
      const seen = watchFsyncs()
      try {
        await write(target, 'new\n', { tempDirectory: staging, inPlaceWhenParentUnwritable: true })
        expect(readFileSync(target, 'utf8')).toBe('new\n')
        expect(seen).toEqual(['file', 'file'])
        expect(readdirSync(join(root, 'stage'))).toEqual([])
      } finally {
        unlock()
      }
    })

    it('fsync: false writes in place without a sync', async () => {
      const root = temp.make()
      const { target, staging, unlock } = unwritableParent(root)
      installRenameForTests(() => { throw errno('EACCES') })
      const seen = watchFsyncs()
      try {
        await write(target, 'new\n', { tempDirectory: staging, inPlaceWhenParentUnwritable: true, fsync: false })
        expect(readFileSync(target, 'utf8')).toBe('new\n')
        expect(seen).toEqual([])
      } finally {
        unlock()
      }
    })

    it.each([
      ['another error code', 'EIO', { inPlaceWhenParentUnwritable: true }],
      ['the option off', 'EACCES', {}],
    ] as const)('%s keeps the old bytes and reports the failure', async (_case, code, options) => {
      const root = temp.make()
      const { target, staging, unlock } = unwritableParent(root)
      installRenameForTests(() => { throw errno(code) })
      try {
        await expect(write(target, 'new\n', { tempDirectory: staging, ...options })).rejects.toMatchObject({ code })
        expect(readFileSync(target, 'utf8')).toBe('old\n')
        expect(readdirSync(join(root, 'stage'))).toEqual([])
      } finally {
        unlock()
      }
    })

    it('a name with no file yet is not written in place', async () => {
      const root = temp.make()
      const { target, staging, unlock } = unwritableParent(root)
      installRenameForTests(() => { throw errno('EACCES') })
      try {
        const fresh = join(root, 'ro/new.md')
        await expect(write(fresh, 'new\n', { tempDirectory: staging, inPlaceWhenParentUnwritable: true })).rejects.toMatchObject({ code: 'EACCES' })
        expect(existsSync(fresh)).toBe(false)
        expect(readFileSync(target, 'utf8')).toBe('old\n')
      } finally {
        unlock()
      }
    })
  })
})

describe('createExclusiveSync', () => {
  it('creates an empty file by default and writes every byte of a multi-byte string', () => {
    const root = temp.make()
    createExclusiveSync(join(root, 'empty'))
    expect(readFileSync(join(root, 'empty'), 'utf8')).toBe('')
    createExclusiveSync(join(root, 'text'), 'é—')
    expect(readFileSync(join(root, 'text'), 'utf8')).toBe('é—')
    createExclusiveSync(join(root, 'bytes'), Buffer.from([0xff, 0x00]))
    expect([...readFileSync(join(root, 'bytes'))]).toEqual([0xff, 0x00])
  })

  it('a writer that claims a full write it did not make throws and leaves no file', () => {
    const root = temp.make()
    installFileWriterForTests((_fd, _buffer, _offset, length) => length)
    expect(() => createExclusiveSync(join(root, 'a'), 'text')).toThrow(FsError)
    expect(existsSync(join(root, 'a'))).toBe(false)
  })
})

describe('entry operations', () => {
  it('touchPathMtimeSync moves a link\'s own mtime, not its target\'s', () => {
    const root = temp.make()
    writeFileSync(join(root, 'real'), 'x')
    symlinkSync(join(root, 'real'), join(root, 'link'))
    const realBefore = statSync(join(root, 'real')).mtimeMs
    const when = new Date('2020-01-02T03:04:05Z')
    touchPathMtimeSync(join(root, 'link'), when)
    expect(lstatSync(join(root, 'link')).mtimeMs).toBe(when.getTime())
    expect(statSync(join(root, 'real')).mtimeMs).toBe(realBefore)
  })

  it('renamePathSync and renamePath move an entry, a link itself included, and refuse a linked parent on either side', async () => {
    const root = temp.make()
    writeFileSync(join(root, 'a'), 'x')
    renamePathSync(join(root, 'a'), join(root, 'b'))
    await renamePath(join(root, 'b'), join(root, 'c'))
    expect(readFileSync(join(root, 'c'), 'utf8')).toBe('x')
    symlinkSync(join(root, 'c'), join(root, 'link'))
    renamePathSync(join(root, 'link'), join(root, 'moved'))
    expect(lstatSync(join(root, 'moved')).isSymbolicLink()).toBe(true)
    mkdirSync(join(root, 'dir'))
    writeFileSync(join(root, 'dir/f'), 'y')
    symlinkSync(join(root, 'dir'), join(root, 'dirlink'))
    expect(() => renamePathSync(join(root, 'c'), join(root, 'dirlink/c'))).toThrow(UntrustedPathError)
    expect(() => renamePathSync(join(root, 'dirlink/f'), join(root, 'f'))).toThrow(UntrustedPathError)
    await expect(renamePath(join(root, 'c'), join(root, 'dirlink/c'))).rejects.toBeInstanceOf(UntrustedPathError)
    expect(existsSync(join(root, 'c'))).toBe(true)
    expect(existsSync(join(root, 'dir/f'))).toBe(true)
  })

  it('openReadNoFollowSync reads a file and refuses a link, final or above', () => {
    const root = temp.make()
    writeFileSync(join(root, 'real'), 'abc')
    symlinkSync(join(root, 'real'), join(root, 'link'))
    symlinkSync(root, join(root, 'dirlink'))
    const fd = openReadNoFollowSync(join(root, 'real'))
    const bytes = Buffer.alloc(3)
    try {
      expect(readSync(fd, bytes, 0, 3, 0)).toBe(3)
    } finally {
      closeSync(fd)
    }
    expect(bytes.toString()).toBe('abc')
    expect(() => openReadNoFollowSync(join(root, 'link'))).toThrow(UntrustedPathError)
    expect(() => openReadNoFollowSync(join(root, 'dirlink/real'))).toThrow(UntrustedPathError)
  })

  it('an append is synced, and a failed one is an FsError with the file left', () => {
    const root = temp.make()
    const path = join(root, 'log')
    const seen = watchFsyncs()
    appendBytesSync(path, 'a')
    expect(seen).toEqual(['file'])
    installFileWriterForTests(() => { throw errno('ENOSPC') })
    expect(() => appendLineSync(path, 'b\n')).toThrow(expect.objectContaining({ name: 'FsError', kind: 'noSpace' }))
    expect(readFileSync(path, 'utf8')).toBe('a')
  })

  it('removeTreeSync reports a folder it may not change as an FsError', () => {
    const root = temp.make()
    mkdirSync(join(root, 'locked/sub'), { recursive: true })
    chmodSync(join(root, 'locked'), 0o500)
    try {
      if (!directoryWriteDenied(join(root, 'locked'))) return
      expect(() => removeTreeSync(join(root, 'locked'))).toThrow(FsError)
    } finally {
      if (existsSync(join(root, 'locked'))) chmodSync(join(root, 'locked'), 0o700)
    }
  })

  it('error classes name themselves, and a taken name says why', () => {
    expect(new UntrustedPathError('x').name).toBe('UntrustedPathError')
    const root = temp.make()
    writeFileSync(join(root, 'from'), 'x')
    mkdirSync(join(root, 'dir'))
    expect(() => movePathNoReplaceSync(join(root, 'dir'), join(root, 'from'))).toThrow('Refusing to replace an existing path.')
  })
})

it('writeFileAtomicSync refuses an async beforeRename and leaves the old file', () => {
  const root = temp.make()
  const target = join(root, 'a.md')
  writeFileSync(target, 'old\n')
  expect(() => writeFileAtomicSync(target, 'x', { beforeRename: async () => undefined })).toThrow('must be synchronous')
  expect(readFileSync(target, 'utf8')).toBe('old\n')
  expect(tempFiles(root)).toEqual([])
})

it('writeFileAtomic waits for an async beforeRename before it publishes', async () => {
  const root = temp.make()
  const target = join(root, 'a.md')
  let existedDuring = true
  await writeFileAtomic(target, 'new\n', {
    beforeRename: async (path) => {
      await Promise.resolve()
      existedDuring = existsSync(target)
      expect(readFileSync(path, 'utf8')).toBe('new\n')
    },
  })
  expect(existedDuring).toBe(false)
  expect(existsSync(target)).toBe(true)
})

describe('atomicTempWriterPid', () => {
  it.each([
    ['.ptmp-123-0123456789ab', 123],
    ['.ptmp-123-0123456789a', null],
    ['.ptmp-123-0123456789abc', null],
    ['.ptmp-123-0123456789AB', null],
    ['x.ptmp-123-0123456789ab', null],
    ['.ptmp-123-0123456789ab.md', null],
    ['.ptmp--0123456789ab', null],
  ])('%s is %s', (name, pid) => {
    expect(atomicTempWriterPid(name)).toBe(pid)
  })

  it('reads the pid of a temp file a real write stages', () => {
    const root = temp.make()
    let pid: number | null = null
    writeFileAtomicSync(join(root, 'a.md'), 'x', { beforeRename: (path) => { pid = atomicTempWriterPid(basename(path)) } })
    expect(pid).toBe(process.pid)
  })
})

describe('publishExistingSync', () => {
  it('renames the file over the destination, or onto a free name', () => {
    const root = temp.make()
    writeFileSync(join(root, 'tmp'), 'new\n')
    writeFileSync(join(root, 'a.md'), 'old\n')
    publishExistingSync(join(root, 'tmp'), join(root, 'a.md'))
    expect(readFileSync(join(root, 'a.md'), 'utf8')).toBe('new\n')
    expect(existsSync(join(root, 'tmp'))).toBe(false)
    writeFileSync(join(root, 'tmp'), 'free\n')
    publishExistingSync(join(root, 'tmp'), join(root, 'b.md'))
    expect(readFileSync(join(root, 'b.md'), 'utf8')).toBe('free\n')
  })

  it('refuses a symlink at the destination or above it, and leaves the temp file', () => {
    const root = temp.make()
    writeFileSync(join(root, 'tmp'), 'new\n')
    writeFileSync(join(root, 'real.md'), 'real\n')
    symlinkSync(join(root, 'real.md'), join(root, 'link.md'))
    mkdirSync(join(root, 'dir'))
    symlinkSync(join(root, 'dir'), join(root, 'dirlink'))
    expect(() => publishExistingSync(join(root, 'tmp'), join(root, 'link.md'))).toThrow(UntrustedPathError)
    expect(() => publishExistingSync(join(root, 'tmp'), join(root, 'dirlink/a.md'))).toThrow(UntrustedPathError)
    expect(readFileSync(join(root, 'real.md'), 'utf8')).toBe('real\n')
    expect(existsSync(join(root, 'tmp'))).toBe(true)
  })

  it('an lstat failure other than a missing name is thrown', () => {
    const root = temp.make()
    writeFileSync(join(root, 'tmp'), 'new\n')
    writeFileSync(join(root, 'file'), 'x')
    expect(() => publishExistingSync(join(root, 'tmp'), join(root, 'file/a.md'))).toThrow(/ENOTDIR/u)
    expect(existsSync(join(root, 'tmp'))).toBe(true)
  })
})

describe('appendLineSync and appendBytesSync', () => {
  it('creates the file at the mode asked for and appends whole lines', () => {
    const root = temp.make()
    const path = join(root, 'log.jsonl')
    appendLineSync(path, 'one\n', 0o640)
    appendLineSync(path, 'two\n')
    expect(readFileSync(path, 'utf8')).toBe('one\ntwo\n')
    expectMode(path, 0o640)
    appendLineSync(join(root, 'default.jsonl'), 'x\n')
    expectMode(join(root, 'default.jsonl'), 0o644)
  })

  it('a file torn mid-line gets a newline first; an empty one and a whole one do not', () => {
    const root = temp.make()
    const path = join(root, 'log.jsonl')
    writeFileSync(path, '{"torn":')
    appendLineSync(path, 'next\n')
    expect(readFileSync(path, 'utf8')).toBe('{"torn":\nnext\n')
    writeFileSync(path, '')
    appendLineSync(path, 'first\n')
    expect(readFileSync(path, 'utf8')).toBe('first\n')
  })

  it('appendBytesSync adds exactly the bytes, string or buffer, with no newline repair', () => {
    const root = temp.make()
    const path = join(root, 'log')
    appendBytesSync(path, 'a')
    appendBytesSync(path, Buffer.from('b'))
    expect(readFileSync(path, 'utf8')).toBe('ab')
    expectMode(path, 0o644)
  })

  it('refuses a symlink, final or above, and reports a failed open as the raw error', () => {
    const root = temp.make()
    writeFileSync(join(root, 'real'), 'real\n')
    symlinkSync(join(root, 'real'), join(root, 'link'))
    mkdirSync(join(root, 'dir'))
    symlinkSync(join(root, 'dir'), join(root, 'dirlink'))
    expect(() => appendLineSync(join(root, 'link'), 'x\n')).toThrow(/ELOOP|symbolic/u)
    expect(() => appendLineSync(join(root, 'dirlink/a'), 'x\n')).toThrow(UntrustedPathError)
    expect(readFileSync(join(root, 'real'), 'utf8')).toBe('real\n')
  })
})

describe('removePathSync, removeTreeSync and removeEmptyDirectoriesSync', () => {
  it('removePathSync removes a file, and a symlink without its target', () => {
    const root = temp.make()
    writeFileSync(join(root, 'real'), 'x')
    symlinkSync(join(root, 'real'), join(root, 'link'))
    removePathSync(join(root, 'link'))
    expect(existsSync(join(root, 'real'))).toBe(true)
    expect(existsSync(join(root, 'link'))).toBe(false)
    removePathSync(join(root, 'real'))
    expect(existsSync(join(root, 'real'))).toBe(false)
  })

  it('removePathSync reports a missing name as FsError and refuses a linked parent', () => {
    const root = temp.make()
    mkdirSync(join(root, 'dir'))
    writeFileSync(join(root, 'dir/a'), 'x')
    symlinkSync(join(root, 'dir'), join(root, 'dirlink'))
    expect(() => removePathSync(join(root, 'none'))).toThrow(FsError)
    expect(() => removePathSync(join(root, 'none'))).toThrow(expect.objectContaining({ kind: 'notFound', code: 'ENOENT' }))
    expect(() => removePathSync(join(root, 'dirlink/a'))).toThrow(UntrustedPathError)
    expect(existsSync(join(root, 'dir/a'))).toBe(true)
  })

  it('removeTreeSync removes a whole tree, is quiet on a missing path and refuses a linked parent', () => {
    const root = temp.make()
    mkdirSync(join(root, 'tree/sub'), { recursive: true })
    writeFileSync(join(root, 'tree/sub/a'), 'x')
    removeTreeSync(join(root, 'tree'))
    expect(existsSync(join(root, 'tree'))).toBe(false)
    expect(() => removeTreeSync(join(root, 'tree'))).not.toThrow()
    mkdirSync(join(root, 'dir/keep'), { recursive: true })
    symlinkSync(join(root, 'dir'), join(root, 'dirlink'))
    expect(() => removeTreeSync(join(root, 'dirlink/keep'))).toThrow(UntrustedPathError)
    expect(existsSync(join(root, 'dir/keep'))).toBe(true)
  })

  it('removeEmptyDirectoriesSync: true when gone or absent, false on a file, a link inside or a linked root', () => {
    const root = temp.make()
    mkdirSync(join(root, 'empty/a/b'), { recursive: true })
    expect(removeEmptyDirectoriesSync(join(root, 'empty'))).toBe(true)
    expect(existsSync(join(root, 'empty'))).toBe(false)
    expect(removeEmptyDirectoriesSync(join(root, 'none'))).toBe(true)

    writeFileSync(join(root, 'file'), 'x')
    expect(removeEmptyDirectoriesSync(join(root, 'file'))).toBe(false)
    expect(existsSync(join(root, 'file'))).toBe(true)

    mkdirSync(join(root, 'mixed/gone'), { recursive: true })
    mkdirSync(join(root, 'mixed/kept'))
    writeFileSync(join(root, 'mixed/kept/a'), 'x')
    expect(removeEmptyDirectoriesSync(join(root, 'mixed'))).toBe(false)
    expect(readdirSync(join(root, 'mixed'))).toEqual(['kept'])

    mkdirSync(join(root, 'holder'))
    symlinkSync(join(root, 'file'), join(root, 'holder/link'))
    expect(removeEmptyDirectoriesSync(join(root, 'holder'))).toBe(false)
    expect(lstatSync(join(root, 'holder/link')).isSymbolicLink()).toBe(true)

    mkdirSync(join(root, 'dir'))
    symlinkSync(join(root, 'dir'), join(root, 'dirlink'))
    expect(() => removeEmptyDirectoriesSync(join(root, 'dirlink'))).toThrow(UntrustedPathError)
    expect(existsSync(join(root, 'dir'))).toBe(true)
  })

  it('removeEmptyDirectoriesSync reports an unreadable folder as permission', () => {
    const root = temp.make()
    mkdirSync(join(root, 'locked/sub'), { recursive: true })
    chmodSync(join(root, 'locked'), 0o000)
    try {
      if (!directoryWriteDenied(join(root, 'locked'))) return
      expect(() => removeEmptyDirectoriesSync(join(root, 'locked'))).toThrow(expect.objectContaining({ kind: 'permission', code: 'EACCES' }))
    } finally {
      if (existsSync(join(root, 'locked'))) chmodSync(join(root, 'locked'), 0o700)
    }
  })

  // The folder itself can be read (so it looks empty) while the parent forbids removing it.
  // That is a permission failure, not "still not empty".
  it('removeEmptyDirectoriesSync reports rmdir permission as permission, not as a kept folder', () => {
    const root = temp.make()
    const parent = join(root, 'parent')
    const dir = join(parent, 'empty')
    mkdirSync(dir, { recursive: true })
    chmodSync(parent, 0o500)
    try {
      if (!directoryWriteDenied(parent)) return
      expect(() => removeEmptyDirectoriesSync(dir)).toThrow(expect.objectContaining({ kind: 'permission', code: 'EACCES' }))
      expect(existsSync(dir)).toBe(true)
    } finally {
      chmodSync(parent, 0o700)
    }
  })
})

describe('owner file copies, modes, handles and in-place replace', () => {
  it('removePathIfPresent drops a file, ignores a missing name and refuses a linked parent', async () => {
    const root = temp.make()
    writeFileSync(join(root, 'a'), 'x')
    removePathIfPresentSync(join(root, 'a'))
    expect(existsSync(join(root, 'a'))).toBe(false)
    expect(() => removePathIfPresentSync(join(root, 'a'))).not.toThrow()
    mkdirSync(join(root, 'dir'))
    writeFileSync(join(root, 'dir/a'), 'x')
    symlinkSync(join(root, 'dir'), join(root, 'dirlink'))
    expect(() => removePathIfPresentSync(join(root, 'dirlink/a'))).toThrow(UntrustedPathError)
    await removePathIfPresent(join(root, 'dir/a'))
    expect(existsSync(join(root, 'dir/a'))).toBe(false)
    await expect(removePathIfPresent(join(root, 'dir/a'))).resolves.toBeUndefined()
  })

  it('removeTree removes a tree and is quiet when the name is already gone', async () => {
    const root = temp.make()
    mkdirSync(join(root, 'tree/sub'), { recursive: true })
    writeFileSync(join(root, 'tree/sub/a'), 'x')
    await removeTree(join(root, 'tree'))
    expect(existsSync(join(root, 'tree'))).toBe(false)
    await expect(removeTree(join(root, 'tree'))).resolves.toBeUndefined()
  })

  it('copyPathSync copies bytes, refuses a symlink and an exclusive copy of an existing name', () => {
    const root = temp.make()
    writeFileSync(join(root, 'src'), 'bytes')
    copyPathSync(join(root, 'src'), join(root, 'dst'))
    expect(readFileSync(join(root, 'dst'), 'utf8')).toBe('bytes')
    writeFileSync(join(root, 'taken'), 'old')
    expect(() => copyPathSync(join(root, 'src'), join(root, 'taken'), constants.COPYFILE_EXCL)).toThrow(expect.objectContaining({ code: 'EEXIST' }))
    expect(readFileSync(join(root, 'taken'), 'utf8')).toBe('old')
    symlinkSync(join(root, 'src'), join(root, 'link'))
    expect(() => copyPathSync(join(root, 'link'), join(root, 'nope'))).toThrow(UntrustedPathError)
    expect(existsSync(join(root, 'nope'))).toBe(false)
  })

  it('setPathMode sets bits and refuses a symlink', async () => {
    const root = temp.make()
    writeFileSync(join(root, 'file'), 'x')
    setPathModeSync(join(root, 'file'), 0o640)
    expectMode(join(root, 'file'), 0o640)
    await setPathMode(join(root, 'file'), 0o600)
    expectMode(join(root, 'file'), 0o600)
    symlinkSync(join(root, 'file'), join(root, 'link'))
    expect(() => setPathModeSync(join(root, 'link'), 0o700)).toThrow(UntrustedPathError)
    expectMode(join(root, 'file'), 0o600)
  })

  it('openAtomicWriteHandle publishes the new bytes only on commit', async () => {
    const root = temp.make()
    const file = join(root, 'out')
    writeFileSync(file, 'old-bytes')
    const replacing = await openAtomicWriteHandle(file, 0o600)
    await replacing.handle.writeFile('new')
    expect(readFileSync(file, 'utf8')).toBe('old-bytes')
    await replacing.commit()
    expect(readFileSync(file, 'utf8')).toBe('new')
    expect(readdirSync(root)).toEqual(['out'])
    const created = join(root, 'created')
    const handle = await openAtomicWriteHandle(created, 0o640)
    await handle.handle.writeFile('n')
    await handle.commit()
    expectMode(created, 0o640)
  })

  it('openAtomicWriteHandle keeps the old bytes when the publish rename fails', async () => {
    const root = temp.make()
    const file = join(root, 'out')
    writeFileSync(file, 'old-bytes')
    const writing = await openAtomicWriteHandle(file)
    await writing.handle.writeFile('new')
    installRenameForTests(() => { throw Object.assign(new Error('boom'), { code: 'EIO' }) })
    try {
      await expect(writing.commit()).rejects.toThrow()
    } finally {
      installRenameForTests(null)
    }
    expect(readFileSync(file, 'utf8')).toBe('old-bytes')
    expect(readdirSync(root)).toEqual(['out'])
  })

  it('openAtomicWriteHandle abort leaves the old file and no temp file', async () => {
    const root = temp.make()
    const file = join(root, 'out')
    writeFileSync(file, 'old-bytes')
    const replacing = await openAtomicWriteHandle(file)
    await replacing.handle.writeFile('partial')
    await replacing.abort()
    expect(readFileSync(file, 'utf8')).toBe('old-bytes')
    expect(readdirSync(root)).toEqual(['out'])
    mkdirSync(join(root, 'dir'))
    symlinkSync(join(root, 'dir'), join(root, 'dirlink'))
    await expect(openAtomicWriteHandle(join(root, 'dirlink/a'))).rejects.toThrow(UntrustedPathError)
  })
})

describe('vault folder availability', () => {
  it('names what is wrong with the folder', () => {
    const root = temp.make()
    writeFileSync(join(root, 'file'), 'x')
    mkdirSync(join(root, 'locked'))
    expect(vaultFolderAvailability(root)).toBe('ok')
    expect(vaultFolderAvailability(join(root, 'none'))).toBe('missing')
    expect(vaultFolderAvailability(join(root, 'file'))).toBe('missing')
    expect(vaultFolderAvailability(join(root, 'file/below'))).toBe('missing')
    expect(vaultFolderMissing(root)).toBe(false)
    expect(vaultFolderMissing(join(root, 'none'))).toBe(true)
    for (const bits of [0o300, 0o500, 0o600]) {
      chmodSync(join(root, 'locked'), bits)
      if (!directoryWriteDenied(join(root, 'locked'))) continue
      expect(vaultFolderAvailability(join(root, 'locked'))).toBe('permission')
    }
    chmodSync(join(root, 'locked'), 0o700)
    expect(vaultFolderAvailability(join(root, 'locked'))).toBe('ok')
    expect(vaultFolderAvailability(`${root}/bad\0name`)).toBe('io')
  })

  it('the missing-folder error names the folder', () => {
    expect(vaultFolderMissingError('/gone').message).toBe('Vault folder not found at /gone.')
  })
})

describe('ensureDirectoryInsideVault', () => {
  it('makes each missing folder, keeps existing ones and returns the absolute path', () => {
    const root = temp.make()
    mkdirSync(join(root, 'a'))
    expect(ensureDirectoryInsideVault(root, 'a/b/c')).toBe(resolve(root, 'a/b/c'))
    expect(statSync(join(root, 'a/b/c')).isDirectory()).toBe(true)
    expect(ensureDirectoryInsideVault(root, 'a/b/c')).toBe(resolve(root, 'a/b/c'))
    expect(ensureDirectoryInsideVault(root, '.')).toBe(resolve(root))
    expect(ensureParentInsideVault(root, 'p/q/note.md')).toBe(resolve(root, 'p/q'))
    expect(statSync(join(root, 'p/q')).isDirectory()).toBe(true)
    expect(existsSync(join(root, 'p/q/note.md'))).toBe(false)
  })

  it('never re-creates a missing vault and refuses a path that leaves it', () => {
    const parent = temp.make()
    const root = join(parent, 'vault')
    expect(() => ensureDirectoryInsideVault(root, 'a')).toThrow(`Vault folder not found at ${root}.`)
    expect(existsSync(root)).toBe(false)
    mkdirSync(root)
    expect(() => ensureDirectoryInsideVault(root, '../outside')).toThrow(UntrustedPathError)
    expect(() => ensureDirectoryInsideVault(root, '/elsewhere')).toThrow(UntrustedPathError)
    expect(existsSync(join(parent, 'outside'))).toBe(false)
  })

  it('a name that looks like a parent step stays inside', () => {
    const root = temp.make()
    expect(ensureDirectoryInsideVault(root, '..hidden/x')).toBe(resolve(root, '..hidden/x'))
    expect(statSync(join(root, '..hidden/x')).isDirectory()).toBe(true)
  })

  it('a file in the way is an FsError, and a read-only parent is permission', () => {
    const root = temp.make()
    writeFileSync(join(root, 'file'), 'x')
    expect(() => ensureDirectoryInsideVault(root, 'file/below')).toThrow(FsError)
    expect(() => ensureDirectoryInsideVault(root, 'file/below')).toThrow(expect.objectContaining({ code: 'ENOTDIR', kind: 'io' }))
    mkdirSync(join(root, 'ro'))
    chmodSync(join(root, 'ro'), 0o500)
    try {
      if (directoryWriteDenied(join(root, 'ro'))) {
        expect(() => ensureDirectoryInsideVault(root, 'ro/x')).toThrow(expect.objectContaining({ code: 'EACCES', kind: 'permission' }))
      }
    } finally {
      chmodSync(join(root, 'ro'), 0o700)
    }
  })
})

it('directoryKeepsFileModes reports whether the volume keeps an exec bit, removes its probe and leaves the other file', () => {
  const root = temp.make()
  writeFileSync(join(root, 'kept'), 'x')
  chmodSync(join(root, 'kept'), 0o600)
  const keptMode = mode(join(root, 'kept'))
  expect(directoryKeepsFileModes(root)).toBe(keptMode === 0o600)
  expect(readdirSync(root)).toEqual(['kept'])
  expect(mode(join(root, 'kept'))).toBe(keptMode)
})

describe('movePathNoReplaceSync', () => {
  const planted = () => {
    const root = temp.make()
    writeFileSync(join(root, 'from'), 'x')
    return { root, from: join(root, 'from'), to: join(root, 'to') }
  }

  it('moves a file and a directory onto a free name', () => {
    const { root, from, to } = planted()
    movePathNoReplaceSync(from, to)
    expect(readFileSync(to, 'utf8')).toBe('x')
    expect(existsSync(from)).toBe(false)
    mkdirSync(join(root, 'dir'))
    writeFileSync(join(root, 'dir/a'), 'y')
    movePathNoReplaceSync(join(root, 'dir'), join(root, 'moved'))
    expect(readFileSync(join(root, 'moved/a'), 'utf8')).toBe('y')
    expect(existsSync(join(root, 'dir'))).toBe(false)
  })

  it('refuses a taken name for a file and for a directory, and moves nothing', () => {
    const { root, from, to } = planted()
    writeFileSync(to, 'taken')
    expect(() => movePathNoReplaceSync(from, to)).toThrow(expect.objectContaining({ code: 'EEXIST', kind: 'exists' }))
    expect(readFileSync(to, 'utf8')).toBe('taken')
    expect(existsSync(from)).toBe(true)
    mkdirSync(join(root, 'dir'))
    expect(() => movePathNoReplaceSync(join(root, 'dir'), to)).toThrow(FsError)
    expect(existsSync(join(root, 'dir'))).toBe(true)
  })

  it('a missing source is notFound, and a linked parent on either side is refused', () => {
    const { root, from, to } = planted()
    expect(() => movePathNoReplaceSync(join(root, 'none'), to)).toThrow(expect.objectContaining({ kind: 'notFound' }))
    mkdirSync(join(root, 'dir'))
    symlinkSync(join(root, 'dir'), join(root, 'dirlink'))
    expect(() => movePathNoReplaceSync(from, join(root, 'dirlink/to'))).toThrow(UntrustedPathError)
    writeFileSync(join(root, 'dir/a'), 'x')
    expect(() => movePathNoReplaceSync(join(root, 'dirlink/a'), to)).toThrow(UntrustedPathError)
    expect(existsSync(from)).toBe(true)
    expect(existsSync(to)).toBe(false)
  })

  it.each(['ENOTSUP', 'EOPNOTSUPP', 'EPERM'])('a volume whose hard link fails with %s falls back to a checked rename', (code) => {
    const { from, to } = planted()
    installHardLinkForTests(() => { throw errno(code) })
    movePathNoReplaceSync(from, to)
    expect(readFileSync(to, 'utf8')).toBe('x')
    expect(existsSync(from)).toBe(false)
  })

  it('a hard link failing any other way is an FsError, and the file stays', () => {
    const { from, to } = planted()
    installHardLinkForTests(() => { throw errno('EIO') })
    expect(() => movePathNoReplaceSync(from, to)).toThrow(expect.objectContaining({ code: 'EIO', kind: 'io' }))
    expect(existsSync(from)).toBe(true)
    expect(existsSync(to)).toBe(false)
  })

  it('MoveUnfinishedError keeps the code and maps it to a kind', () => {
    const error = new MoveUnfinishedError('EACCES', 'denied')
    expect(error).toBeInstanceOf(FsError)
    expect(error).toMatchObject({ name: 'MoveUnfinishedError', code: 'EACCES', kind: 'permission', message: 'denied' })
  })
})

describe('copyFilteredTree', () => {
  const planted = () => {
    const root = temp.make()
    const source = join(root, 'source')
    mkdirSync(join(source, 'sub/deep'), { recursive: true })
    mkdirSync(join(source, 'skip'))
    writeFileSync(join(source, 'a.md'), 'aaa')
    writeFileSync(join(source, 'sub/b.md'), 'bb')
    writeFileSync(join(source, 'sub/deep/c.md'), 'c')
    writeFileSync(join(source, 'skip/d.md'), 'd')
    symlinkSync('a.md', join(source, 'rel-link'))
    return { root, source, destination: join(root, 'copy') }
  }

  it('copies what the filter keeps, by relative posix path, keeps links verbatim and keeps mtimes', async () => {
    const { source, destination } = planted()
    const old = new Date('2020-01-02T03:04:05Z')
    utimesSync(join(source, 'sub/b.md'), old, old)
    const asked: string[] = []
    await copyFilteredTree(source, destination, (rel) => {
      asked.push(rel)
      return rel !== 'skip'
    })
    expect(readFileSync(join(destination, 'a.md'), 'utf8')).toBe('aaa')
    expect(readFileSync(join(destination, 'sub/deep/c.md'), 'utf8')).toBe('c')
    expect(existsSync(join(destination, 'skip'))).toBe(false)
    expect(readlinkSync(join(destination, 'rel-link'))).toBe('a.md')
    expect(statSync(join(destination, 'sub/b.md')).mtime.getTime()).toBe(old.getTime())
    expect(asked).toContain('sub/deep/c.md')
    expect(asked).not.toContain('')
    expect(asked).not.toContain('skip/d.md')
  })

  it('reports each regular file and its bytes, and not a link, a folder or a filtered file', async () => {
    const { source, destination } = planted()
    const heard: { files: number; bytes: number }[] = []
    await copyFilteredTree(source, destination, (rel) => rel !== 'skip', { onProgress: (progress) => heard.push(progress) })
    expect(heard.map((entry) => entry.files)).toEqual([1, 2, 3])
    expect(heard.at(-1)).toEqual({ files: 3, bytes: 6 })
    expect(new Set(heard).size).toBe(3)
  })

  it('refuses the source itself, a folder inside it and a taken destination', async () => {
    const { source, destination } = planted()
    await expect(copyFilteredTree(source, source, () => true)).rejects.toThrow('into itself')
    await expect(copyFilteredTree(source, join(source, 'sub/new'), () => true)).rejects.toMatchObject({ code: 'EINVAL', kind: 'io' })
    expect(existsSync(join(source, 'sub/new'))).toBe(false)
    mkdirSync(destination)
    await expect(copyFilteredTree(source, destination, () => true)).rejects.toMatchObject({ code: 'EEXIST', kind: 'exists' })
    expect(existsSync(destination)).toBe(true)
  })

  it('a sibling whose name starts with the source name is not inside it', async () => {
    const { source } = planted()
    await copyFilteredTree(source, `${source}-copy`, () => true)
    expect(readFileSync(`${source}-copy/a.md`, 'utf8')).toBe('aaa')
  })

  it('an aborted copy and a throwing filter remove the new folder', async () => {
    const { source, destination } = planted()
    const controller = new AbortController()
    controller.abort(errno('ECANCELED'))
    await expect(copyFilteredTree(source, destination, () => true, { signal: controller.signal })).rejects.toMatchObject({ code: 'ECANCELED' })
    expect(existsSync(destination)).toBe(false)
    await expect(copyFilteredTree(source, destination, () => { throw errno('EIO') })).rejects.toBeInstanceOf(FsError)
    expect(existsSync(destination)).toBe(false)
  })
})

describe('in-place publish when the parent check is unknown', () => {
  it('an EIO from the writable check does not truncate the existing file (READ-2)', async () => {
    const root = temp.make()
    const target = join(root, 'a.md')
    writeFileSync(target, 'old\n')
    installRenameForTests(() => { throw errno('EACCES') })
    installAccessForTests(() => { throw errno('EIO') })
    await expect(writeFileAtomic(target, 'new\n', { inPlaceWhenParentUnwritable: true })).rejects.toMatchObject({ code: 'EACCES' })
    expect(readFileSync(target, 'utf8')).toBe('old\n')
  })
})
