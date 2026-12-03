/**
 * Fault injection for the filesystem owner. A short write, a full disk, and a
 * permission error leave the previous file in place and throw FsError. A kill
 * between the temp file and the rename does the same. Compare-before-write
 * refuses when the bytes on disk are no longer the ones the editor read.
 */
import { spawn } from 'node:child_process'
import { existsSync, fstatSync, fsyncSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from 'node:fs'
import { dirname, join, resolve, win32 } from 'node:path'
import { Readable } from 'node:stream'
import { finished, pipeline } from 'node:stream/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { backoffDelayMs } from '../src/domain/backoff'
import { contentRevision } from '../src/domain/contentRevision'
import { FsError, UntrustedPathError, appendBytesSync, assertNoSymlinkComponent, createExclusiveSync, hardLinkSync, ensurePrivateDirectory, installFileWriterForTests, installFsyncForTests, installHardLinkForTests, installRenameForTests, movePathNoReplaceSync, openExclusiveOwnerWriteStream, removeEmptyDirectoriesSync, renamePathSync, sharingViolationRetry, writeFileAtomic, writeFileAtomicSync } from './atomicWrite'
import { vaultWritePreconditionResult } from './vaultConditionalWrite'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

type FileWriter = (fd: number, buffer: Buffer, offset: number, length: number) => number

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const folders: string[] = []

function folder() {
  const path = temp.make('poutine-fs-fault-')
  folders.push(path)
  return path
}

afterEach(() => {
  installFileWriterForTests(null)
  installHardLinkForTests(null)
  installFsyncForTests(null)
  installRenameForTests(null)
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true })
})

function plant(name = 'note.md', text = 'old\n') {
  const root = folder()
  const target = join(root, name)
  writeFileAtomicSync(target, text, { mode: 0o644 })
  return target
}

/** Record file and parent fsyncs. The file must already exist when its descriptor is synced. */
function watchFsync(root: string, target: string): string[] {
  const order: string[] = []
  const parentIno = statSync(root).ino
  installFsyncForTests((fd) => {
    const info = fstatSync(fd)
    if (info.isDirectory()) order.push(info.ino === parentIno ? 'parent' : `dir:${info.ino}`)
    else order.push(info.ino === statSync(target).ino ? 'file' : `file:${info.ino}`)
    fsyncSync(fd)
  })
  return order
}

function failFileFsync(): void {
  installFsyncForTests((fd) => {
    if (!fstatSync(fd).isDirectory()) throw Object.assign(new Error('EIO: fsync failed'), { code: 'EIO', syscall: 'fsync' })
    fsyncSync(fd)
  })
}

function enoent(filePath: string): Error {
  return Object.assign(new Error(`ENOENT: ${filePath}`), { code: 'ENOENT' })
}

describe('assertNoSymlinkComponent (WN7)', () => {
  it('refuses a real symlink and still allows the macOS root symlink and a missing tail', () => {
    const root = folder()
    const real = join(root, 'real')
    mkdirSync(real)
    symlinkSync(real, join(root, 'linked'))
    expect(() => assertNoSymlinkComponent(join(root, 'linked', 'note.md'))).toThrow(UntrustedPathError)
    expect(() => assertNoSymlinkComponent(join(real, 'missing', 'note.md'))).not.toThrow()

    if (process.platform !== 'win32') {
      const seen: string[] = []
      const missing = '/tmp/poutine-wn7-missing/note.md'
      expect(() => assertNoSymlinkComponent(missing, {
        stat: (filePath) => {
          seen.push(filePath)
          if (filePath === '/tmp') return { isSymbolicLink: () => true }
          throw Object.assign(new Error(`ENOENT: ${filePath}`), { code: 'ENOENT' })
        },
        readlink: () => 'private/tmp',
      })).not.toThrow()
      expect(seen).toEqual(['/tmp', '/private'])
    }
  })

  it('lstats the path.win32 path, not a drive-relative or stripped UNC path', () => {
    const driveSeen: string[] = []
    const driveLinks = new Set(['C:\\Users\\example'])
    const driveDirs = new Set(['C:\\Users'])
    expect(() => assertNoSymlinkComponent('C:\\Users\\example\\vault\\note.md', {
      pathApi: win32,
      stat: (filePath) => {
        driveSeen.push(filePath)
        if (driveLinks.has(filePath)) return { isSymbolicLink: () => true }
        if (driveDirs.has(filePath)) return { isSymbolicLink: () => false }
        throw enoent(filePath)
      },
    })).toThrow(UntrustedPathError)
    expect(driveSeen).toEqual(['C:\\Users', 'C:\\Users\\example'])

    const uncSeen: string[] = []
    expect(() => assertNoSymlinkComponent('\\\\nas\\share\\vault\\note.md', {
      pathApi: win32,
      stat: (filePath) => {
        uncSeen.push(filePath)
        if (filePath === '\\\\nas\\share\\vault') return { isSymbolicLink: () => true }
        throw enoent(filePath)
      },
    })).toThrow(UntrustedPathError)
    expect(uncSeen).toEqual(['\\\\nas\\share\\vault'])

    const tailSeen: string[] = []
    const parents = new Set(['C:\\Users', 'C:\\Users\\example'])
    expect(() => assertNoSymlinkComponent('C:\\Users\\example\\new\\note.md', {
      pathApi: win32,
      stat: (filePath) => {
        tailSeen.push(filePath)
        if (parents.has(filePath)) return { isSymbolicLink: () => false }
        throw enoent(filePath)
      },
    })).not.toThrow()
    expect(tailSeen).toEqual(['C:\\Users', 'C:\\Users\\example', 'C:\\Users\\example\\new'])
  })
})

describe('hardLinkSync', () => {
  it('links a file, refuses an existing link name, and refuses a path through a symlink', () => {
    const root = folder()
    const real = join(root, 'real')
    mkdirSync(real)
    symlinkSync(real, join(root, 'linked'))
    writeFileSync(join(real, 'a.txt'), 'bytes')
    hardLinkSync(join(real, 'a.txt'), join(real, 'b.txt'))
    expect(readFileSync(join(real, 'b.txt'), 'utf8')).toBe('bytes')
    expect(() => hardLinkSync(join(real, 'a.txt'), join(real, 'b.txt'))).toThrow(/EEXIST/)
    expect(() => hardLinkSync(join(root, 'linked', 'a.txt'), join(real, 'c.txt'))).toThrow(UntrustedPathError)
    expect(() => hardLinkSync(join(real, 'a.txt'), join(root, 'linked', 'c.txt'))).toThrow(UntrustedPathError)
  })
})

describe('openExclusiveOwnerWriteStream', () => {
  it('writes an owner-only file and refuses a name or symlink that already exists', async () => {
    const root = folder()
    const target = join(root, 'backup.tgz')
    const stream = openExclusiveOwnerWriteStream(target)
    stream.end('archive')
    await finished(stream)
    if (process.platform !== 'win32') expect(statSync(target).mode & 0o777).toBe(0o600)
    expect(readFileSync(target, 'utf8')).toBe('archive')

    expect(() => openExclusiveOwnerWriteStream(target)).toThrow(expect.objectContaining({ name: 'FsError', kind: 'exists', code: 'EEXIST' }))
    expect(readFileSync(target, 'utf8')).toBe('archive')

    const outside = folder()
    const linked = join(root, 'linked')
    symlinkSync(outside, linked)
    expect(() => openExclusiveOwnerWriteStream(join(linked, 'backup.tgz'))).toThrow(UntrustedPathError)
    expect(existsSync(join(outside, 'backup.tgz'))).toBe(false)

    const real = join(root, 'real')
    writeFileSync(real, 'keep')
    symlinkSync(real, join(root, 'alias'))
    expect(() => openExclusiveOwnerWriteStream(join(root, 'alias'))).toThrow(UntrustedPathError)
    expect(readFileSync(real, 'utf8')).toBe('keep')
  })

  it('fsyncs the file and its parent directory before finish, and pipeline waits for both', async () => {
    const root = folder()
    const target = join(root, 'backup.tgz')
    const order = watchFsync(root, target)
    const stream = openExclusiveOwnerWriteStream(target)
    stream.on('finish', () => { order.push('finish') })
    await pipeline(Readable.from(['archive']), stream)
    order.push('pipeline')
    expect(order).toEqual(['file', 'parent', 'finish', 'pipeline'])
    expect(readFileSync(target, 'utf8')).toBe('archive')
    if (process.platform !== 'win32') expect(statSync(target).mode & 0o777).toBe(0o600)
  })

  it('a failed file fsync rejects the write and does not finish', async () => {
    const root = folder()
    const target = join(root, 'backup.tgz')
    failFileFsync()
    const stream = openExclusiveOwnerWriteStream(target)
    let finishedOk = false
    stream.on('finish', () => { finishedOk = true })
    await expect(pipeline(Readable.from(['archive']), stream)).rejects.toMatchObject({ name: 'FsError', code: 'EIO', kind: 'io' })
    expect(finishedOk).toBe(false)
    expect(stream.closed).toBe(true)
  })
})

describe('createExclusiveSync', () => {
  it('fsyncs the file and its parent directory before it returns', () => {
    const root = folder()
    const target = join(root, 'claim')
    const order = watchFsync(root, target)
    createExclusiveSync(target, 'lock')
    expect(order).toEqual(['file', 'parent'])
    expect(readFileSync(target, 'utf8')).toBe('lock')
    if (process.platform !== 'win32') expect(statSync(target).mode & 0o777).toBe(0o600)

    expect(() => createExclusiveSync(target, 'other')).toThrow(expect.objectContaining({ name: 'FsError', kind: 'exists', code: 'EEXIST' }))
    expect(readFileSync(target, 'utf8')).toBe('lock')

    const outside = folder()
    const linked = join(root, 'linked')
    symlinkSync(outside, linked)
    expect(() => createExclusiveSync(join(linked, 'claim'))).toThrow(UntrustedPathError)
    expect(existsSync(join(outside, 'claim'))).toBe(false)
  })

  it('a failed file fsync throws and leaves no file', () => {
    const root = folder()
    const target = join(root, 'claim')
    failFileFsync()
    expect(() => createExclusiveSync(target, 'lock')).toThrow(expect.objectContaining({ name: 'FsError', code: 'EIO', kind: 'io' }))
    expect(existsSync(target)).toBe(false)
  })
})

describe('ensurePrivateDirectory (SY9)', () => {
  it('makes the folder and its parents, readable by this user only, and returns it', () => {
    const target = join(folder(), 'plaintext', 'one-operation')
    expect(ensurePrivateDirectory(target)).toBe(target)
    if (process.platform !== 'win32') expect(statSync(target).mode & 0o777).toBe(0o700)
    expect(ensurePrivateDirectory(target)).toBe(target)
  })
})

describe('writeAllSync fault injection', () => {
  it('a writeSync that returns half the bytes throws and leaves the previous file', () => {
    const target = plant()
    const half: FileWriter = (fd, buffer, offset, length) => {
      const n = Math.floor(length / 2)
      if (n <= 0) return 0
      return writeSync(fd, buffer, offset, n)
    }
    installFileWriterForTests(half)
    expect(() => writeFileAtomicSync(target, 'new-bytes-that-must-not-land\n')).toThrow(FsError)
    try {
      writeFileAtomicSync(target, 'new-bytes-that-must-not-land\n')
    } catch (error) {
      expect(error).toMatchObject({ name: 'FsError', kind: 'noSpace', code: 'ENOSPC' })
    }
    expect(readFileSync(target, 'utf8')).toBe('old\n')
    expect(readdirSync(dirname(target)).filter((name) => name.startsWith('.ptmp-'))).toEqual([])
  })

  it('ENOSPC from writeSync throws noSpace and leaves the previous file', () => {
    const target = plant()
    installFileWriterForTests(() => {
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
    })
    expect(() => writeFileAtomicSync(target, 'new\n')).toThrow(FsError)
    try {
      writeFileAtomicSync(target, 'new\n')
    } catch (error) {
      expect(error).toMatchObject({ kind: 'noSpace', code: 'ENOSPC' })
    }
    expect(readFileSync(target, 'utf8')).toBe('old\n')
  })

  it('EACCES from writeSync throws permission and leaves the previous file', () => {
    const target = plant()
    installFileWriterForTests(() => {
      throw Object.assign(new Error('EACCES: permission denied, write'), { code: 'EACCES' })
    })
    try {
      writeFileAtomicSync(target, 'new\n')
      expect.fail('write should have thrown')
    } catch (error) {
      expect(error).toMatchObject({ kind: 'permission', code: 'EACCES' })
    }
    expect(readFileSync(target, 'utf8')).toBe('old\n')
  })

  it('a writeSync that reports success after a short write fails the size check and leaves the previous file', () => {
    const target = plant()
    installFileWriterForTests((fd, buffer, offset, length) => {
      const half = Math.max(1, Math.floor(length / 2))
      writeSync(fd, buffer, offset, Math.min(half, length))
      return length
    })
    try {
      writeFileAtomicSync(target, 'new-bytes-that-must-not-land\n')
      expect.fail('write should have thrown')
    } catch (error) {
      expect(error).toMatchObject({ kind: 'io', code: 'EIO' })
    }
    expect(readFileSync(target, 'utf8')).toBe('old\n')
  })

  it('a kill between the temp write and the rename leaves the previous file whole', async () => {
    const root = folder()
    const target = join(root, 'note.md')
    writeFileSync(target, 'old\n')
    const script = join(root, 'kill-between.mjs')
    const owner = join(repoRoot, 'electron', 'atomicWrite.ts')
    writeFileSync(script, `import { writeFileAtomic } from ${JSON.stringify(pathToFileURL(owner).href)}
const target = process.argv[2]
await writeFileAtomic(target, 'new-bytes-that-must-not-land\\n', {
  beforeRename() {
    process.stdout.write('ready\\n')
    return new Promise(() => {})
  },
})
`)
    const child = spawn(process.execPath, [script, target], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    await new Promise<void>((done, fail) => {
      child.stdout.once('data', () => done())
      child.once('exit', (code) => fail(new Error(`child exited early (${code}): ${stderr}`)))
    })
    child.kill('SIGKILL')
    await new Promise((done) => child.once('exit', done))
    expect(readFileSync(target, 'utf8')).toBe('old\n')
  })

  it('compare-before-write refuses when the file changed and does not replace it', async () => {
    const target = plant('note.md', 'mine\n')
    const expected = contentRevision('mine\n')
    writeFileSync(target, 'theirs\n')
    const result = await vaultWritePreconditionResult(target, expected)
    expect(result).toEqual({ ok: false, reason: 'changed', currentRevision: contentRevision('theirs\n') })
    expect(readFileSync(target, 'utf8')).toBe('theirs\n')
  })

  const noHardLinks = () => {
    throw Object.assign(new Error('ENOTSUP: operation not supported on socket, link'), { code: 'ENOTSUP' })
  }

  it.each([
    ['a volume with hard links', null],
    ['a volume without them, as exFAT and SMB (WN4)', noHardLinks],
  ] as const)('on %s, append writes every byte and neither a move nor an exclusive create replaces an existing file', (_volume, link) => {
    installHardLinkForTests(link)
    const root = folder()
    mkdirSync(join(root, 'note'))
    const source = join(root, 'note/a.md')
    const taken = join(root, 'note/b.md')
    appendBytesSync(source, 'one\n')
    appendBytesSync(source, 'two\n')
    expect(readFileSync(source, 'utf8')).toBe('one\ntwo\n')
    writeFileAtomicSync(taken, 'kept\n', { mode: 0o644 })
    expect(() => movePathNoReplaceSync(source, taken)).toThrow(expect.objectContaining({ kind: 'exists', code: 'EEXIST' }))
    expect(() => writeFileAtomicSync(taken, 'replaced\n', { exclusive: true })).toThrow(expect.objectContaining({ code: 'EEXIST' }))
    expect(readFileSync(source, 'utf8')).toBe('one\ntwo\n')
    expect(readFileSync(taken, 'utf8')).toBe('kept\n')
    const dest = join(root, 'note/c.md')
    movePathNoReplaceSync(source, dest)
    expect(existsSync(source)).toBe(false)
    expect(readFileSync(dest, 'utf8')).toBe('one\ntwo\n')
    writeFileAtomicSync(join(root, 'note/d.md'), 'new\n', { exclusive: true })
    expect(readFileSync(join(root, 'note/d.md'), 'utf8')).toBe('new\n')
    expect(readdirSync(join(root, 'note')).sort()).toEqual(['b.md', 'c.md', 'd.md'])
  })

  it('removeEmptyDirectoriesSync removes only folders that hold no file or link', () => {
    const root = folder()
    mkdirSync(join(root, 'gone/a/b'), { recursive: true })
    mkdirSync(join(root, 'kept/empty'), { recursive: true })
    mkdirSync(join(root, 'kept/file'), { recursive: true })
    mkdirSync(join(root, 'kept/link'), { recursive: true })
    writeFileSync(join(root, 'kept/file/note.md'), 'x\n')
    symlinkSync(join(root, 'gone'), join(root, 'kept/link/to-gone'))
    expect(removeEmptyDirectoriesSync(join(root, 'gone'))).toBe(true)
    expect(existsSync(join(root, 'gone'))).toBe(false)
    expect(removeEmptyDirectoriesSync(join(root, 'kept'))).toBe(false)
    expect(existsSync(join(root, 'kept/empty'))).toBe(false)
    expect(readFileSync(join(root, 'kept/file/note.md'), 'utf8')).toBe('x\n')
    expect(existsSync(join(root, 'kept/link'))).toBe(true)
    expect(removeEmptyDirectoriesSync(join(root, 'missing'))).toBe(true)
  })

  it('a thrown beforeRename leaves the previous file', async () => {
    const target = plant()
    await expect(writeFileAtomic(target, 'new\n', {
      beforeRename: () => { throw new Error('killed') },
    })).rejects.toThrow('killed')
    expect(readFileSync(target, 'utf8')).toBe('old\n')
  })
})

describe('sharing-violation renames (EBUSY, EPERM)', () => {
  function violation(code: 'EPERM' | 'EBUSY'): Error {
    return Object.assign(new Error(`${code}: rename`), { code })
  }

  it.each(['EPERM', 'EBUSY'] as const)('writeFileAtomic retries a %s rename and leaves the old file', async (code) => {
    const target = plant()
    let renames = 0
    const waits: number[] = []
    installRenameForTests(() => {
      renames += 1
      throw violation(code)
    })
    await expect(writeFileAtomic(target, 'new\n', {
      sharingViolationWait: (ms) => { waits.push(ms) },
    })).rejects.toMatchObject({ code })
    expect(readFileSync(target, 'utf8')).toBe('old\n')
    expect(renames).toBe(sharingViolationRetry.retries + 1)
    expect(waits).toEqual([0, 1, 2].map((attempt) => backoffDelayMs(sharingViolationRetry, attempt)))
  })

  it.each(['EPERM', 'EBUSY'] as const)('writeFileAtomicSync retries a %s rename and leaves the old file', (code) => {
    const target = plant()
    let renames = 0
    const waits: number[] = []
    installRenameForTests(() => {
      renames += 1
      throw violation(code)
    })
    expect(() => writeFileAtomicSync(target, 'new\n', {
      sharingViolationWait: (ms) => { waits.push(ms) },
    })).toThrow(expect.objectContaining({ code }))
    expect(readFileSync(target, 'utf8')).toBe('old\n')
    expect(renames).toBe(sharingViolationRetry.retries + 1)
    expect(waits).toEqual([0, 1, 2].map((attempt) => backoffDelayMs(sharingViolationRetry, attempt)))
  })

  it('publishes when a later rename succeeds after EPERM', async () => {
    const target = plant()
    let left = 2
    const waits: number[] = []
    installRenameForTests((from, to) => {
      if (left > 0) {
        left -= 1
        throw violation('EPERM')
      }
      renameSync(from, to)
    })
    await writeFileAtomic(target, 'new\n', { sharingViolationWait: (ms) => { waits.push(ms) } })
    expect(readFileSync(target, 'utf8')).toBe('new\n')
    expect(waits).toEqual([0, 1].map((attempt) => backoffDelayMs(sharingViolationRetry, attempt)))
  })

  it.each(['EPERM', 'EBUSY'] as const)('renamePathSync retries a %s rename and leaves both files', (code) => {
    const root = folder()
    const from = join(root, 'new.md')
    const to = join(root, 'old.md')
    writeFileSync(from, 'new\n')
    writeFileSync(to, 'old\n')
    let renames = 0
    installRenameForTests(() => {
      renames += 1
      throw violation(code)
    })
    expect(() => renamePathSync(from, to)).toThrow(expect.objectContaining({ code }))
    expect(readFileSync(from, 'utf8')).toBe('new\n')
    expect(readFileSync(to, 'utf8')).toBe('old\n')
    expect(renames).toBe(sharingViolationRetry.retries + 1)
  })
})
