import { createRequire } from 'node:module'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { hostPlatform } from './platform/host.ts'
import { applyVaultQueueOp, readVaultFileText, readVaultQueueFileBytes } from './vaultQueueApply'
import { createVaultWriteQueue, type VaultQueueChange, VaultOpPartialError } from './vaultWriteQueue'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const folders: string[] = []
function folder(prefix: string) {
  const path = temp.make(prefix)
  folders.push(path)
  return path
}

afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true })
})

describe('vault queue apply refuses a directory symlink (SEC-1)', () => {
  it('a write and a delete through assets create or remove nothing outside the vault', async () => {
    const root = folder('poutine-queue-vault-')
    const outside = folder('poutine-queue-outside-')
    const secret = join(outside, 'secret.txt')
    writeFileSync(secret, 'secret')
    symlinkSync(outside, join(root, 'assets'))

    await expect(applyVaultQueueOp(root, { type: 'write', path: 'assets/clip.txt', content: 'nope' })).rejects.toThrow(/symbolic link/u)
    expect(existsSync(join(outside, 'clip.txt'))).toBe(false)
    expect(readFileSync(secret, 'utf8')).toBe('secret')

    await expect(applyVaultQueueOp(root, { type: 'delete', path: 'assets/secret.txt' })).rejects.toThrow(/symbolic link/u)
    expect(readFileSync(secret, 'utf8')).toBe('secret')
    expect(lstatSync(join(root, 'assets')).isSymbolicLink()).toBe(true)
  })

  it('deleting the symlink path unlinks the link and leaves the target', async () => {
    const root = folder('poutine-queue-vault-')
    const outside = folder('poutine-queue-outside-')
    const secret = join(outside, 'secret.txt')
    writeFileSync(secret, 'secret')
    symlinkSync(outside, join(root, 'assets'))

    await applyVaultQueueOp(root, { type: 'delete', path: 'assets' })

    expect(existsSync(join(root, 'assets'))).toBe(false)
    expect(readFileSync(secret, 'utf8')).toBe('secret')
    expect(lstatSync(outside).isDirectory()).toBe(true)
  })

  it('appends through the filesystem owner and refuses a move that would replace a file', async () => {
    const root = folder('poutine-queue-vault-')
    mkdirSync(join(root, 'note'))
    await applyVaultQueueOp(root, { type: 'append', path: 'note/a.md', content: 'one\n' })
    await applyVaultQueueOp(root, { type: 'append', path: 'note/a.md', content: 'two\n' })
    expect(readFileSync(join(root, 'note/a.md'), 'utf8')).toBe('one\ntwo\n')
    // A tail cut off mid-line (a sync landed it after this window last looked): the next line starts on its own line, the fragment stays.
    writeFileSync(join(root, 'note/torn.jsonl'), '{"id":"m1"}\n{"id":"m2","ro')
    await applyVaultQueueOp(root, { type: 'append', path: 'note/torn.jsonl', content: '{"id":"m3"}\n' })
    expect(readFileSync(join(root, 'note/torn.jsonl'), 'utf8')).toBe('{"id":"m1"}\n{"id":"m2","ro\n{"id":"m3"}\n')
    writeFileSync(join(root, 'note/b.md'), 'kept\n')
    await expect(applyVaultQueueOp(root, { type: 'move', from: 'note/a.md', to: 'note/b.md' })).rejects.toMatchObject({ kind: 'exists', code: 'EEXIST' })
    expect(readFileSync(join(root, 'note/a.md'), 'utf8')).toBe('one\ntwo\n')
    expect(readFileSync(join(root, 'note/b.md'), 'utf8')).toBe('kept\n')
    await applyVaultQueueOp(root, { type: 'move', from: 'note/a.md', to: 'note/c.md' })
    expect(existsSync(join(root, 'note/a.md'))).toBe(false)
    expect(readFileSync(join(root, 'note/c.md'), 'utf8')).toBe('one\ntwo\n')
  })
})

describe('vault queue apply never re-creates a vault folder that is gone (SE2)', () => {
  it.each([
    { type: 'write' as const, path: 'note/a.md', content: 'x' },
    { type: 'append' as const, path: 'note/a.md', content: 'x' },
    { type: 'move' as const, from: 'note/a.md', to: 'note/b.md' },
  ])('$type refuses and leaves the vault folder missing', async (op) => {
    const root = join(folder('poutine-queue-parent-'), 'Moved Vault')
    await expect(applyVaultQueueOp(root, op)).rejects.toThrow('Vault folder not found')
    expect(existsSync(root)).toBe(false)
  })

  it('still makes the missing folders inside a vault that is there', async () => {
    const root = folder('poutine-queue-vault-')
    await applyVaultQueueOp(root, { type: 'write', path: 'note/assets/x/a.md', content: 'x' })
    expect(readFileSync(join(root, 'note/assets/x/a.md'), 'utf8')).toBe('x')
  })
})

/** A queue on a real folder, with main's own read and apply. */
function realQueue(root: string, changes: VaultQueueChange[]) {
  return createVaultWriteQueue({
    readText: async (path) => readFile(join(root, path), 'utf8').catch(() => null),
    readBytes: (path) => readVaultQueueFileBytes(root, path),
    apply: async (op) => { await applyVaultQueueOp(root, op) },
    commit: async () => ({ committed: false }),
    onCommitHealth: () => undefined,
    emitChange: (change) => { changes.push(change) },
  }, { autoCommit: false })
}

describe('a vault text read by relative path refuses a symlink (SEC-1)', () => {
  // The port main gives the page store, the extraction queue, page OCR, the clip import and the write queue.
  const readVaultText = readVaultFileText

  it('a page text linked to a secret outside the vault is refused, not read into the source', async () => {
    const root = folder('poutine-queue-vault-')
    const outside = folder('poutine-queue-outside-')
    mkdirSync(join(root, 'assets/src_1'), { recursive: true })
    writeFileSync(join(outside, 'id_ed25519'), 'PRIVATE KEY')
    writeFileSync(join(root, 'assets/src_1/page.md'), 'page text')
    symlinkSync(join(outside, 'id_ed25519'), join(root, 'assets/src_1/pg_1.md'))
    symlinkSync(outside, join(root, 'linked'))

    expect(await readVaultText(root, 'assets/src_1/page.md')).toBe('page text')
    expect(await readVaultText(root, 'assets/src_1/none.md')).toBeNull()
    await expect(readVaultText(root, 'assets/src_1/pg_1.md')).rejects.toThrow(/symbolic link/u)
    await expect(readVaultText(root, 'linked/id_ed25519')).rejects.toThrow(/symbolic link/u)
  })
})

describe('a batch never undoes a symlink into a copy of its target (R11, SEC-1)', () => {
  it('reads a regular file, null for nothing, and refuses a link, a dangling link, a folder and a symlinked parent', async () => {
    const root = folder('poutine-queue-vault-')
    const outside = folder('poutine-queue-outside-')
    mkdirSync(join(root, 'note'))
    writeFileSync(join(root, 'note/a.md'), 'a')
    writeFileSync(join(outside, 'secret.txt'), 'secret')
    symlinkSync('../note/a.md', join(root, 'note/in.md'))
    symlinkSync(join(outside, 'secret.txt'), join(root, 'note/out.md'))
    symlinkSync('gone.md', join(root, 'note/dangling.md'))
    symlinkSync(outside, join(root, 'linked'))

    const bytes = await readVaultQueueFileBytes(root, 'note/a.md')
    // The read's own buffer, not a second copy held for the batch (R11).
    expect(Buffer.isBuffer(bytes) && bytes.toString('utf8')).toBe('a')
    expect(await readVaultQueueFileBytes(root, 'note/none.md')).toBeNull()
    for (const path of ['note/in.md', 'note/out.md', 'note/dangling.md']) {
      await expect(readVaultQueueFileBytes(root, path), path).rejects.toThrow(/symbolic link/u)
    }
    await expect(readVaultQueueFileBytes(root, 'note')).rejects.toThrow(/not a regular file/u)
    await expect(readVaultQueueFileBytes(root, 'linked/secret.txt')).rejects.toThrow(/symbolic link/u)
  })

  it('leaves deleted links deleted, tells them and names them, and writes no target bytes into the vault', async () => {
    const root = folder('poutine-queue-vault-')
    const outside = folder('poutine-queue-outside-')
    mkdirSync(join(root, 'assets'))
    writeFileSync(join(root, 'assets/a.png'), 'A')
    writeFileSync(join(outside, 'secret.txt'), 'secret')
    symlinkSync('a.png', join(root, 'assets/in.png'))
    symlinkSync(join(outside, 'secret.txt'), join(root, 'assets/out.png'))
    symlinkSync('gone.png', join(root, 'assets/dangling.png'))
    const changes: VaultQueueChange[] = []

    await expect(realQueue(root, changes).batch([
      { type: 'delete', path: 'assets/in.png' },
      { type: 'delete', path: 'assets/out.png' },
      { type: 'delete', path: 'assets/dangling.png' },
      { type: 'move', from: 'note/missing.md', to: 'note/e.md' },
    ])).rejects.toThrow(/could not be undone/u)

    for (const path of ['assets/in.png', 'assets/out.png', 'assets/dangling.png']) expect(existsSync(join(root, path)) || isLink(join(root, path)), path).toBe(false)
    expect(readFileSync(join(root, 'assets/a.png'), 'utf8')).toBe('A')
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('secret')
    expect(changes.map((change) => `${change.path} ${change.event}`).sort()).toEqual(['assets/dangling.png unlink', 'assets/in.png unlink', 'assets/out.png unlink'])
  })
})

describe('a move that links its target but cannot unlink its source (R11)', () => {
  it('keeps both paths, tells each once as it is on disk, and names them', async () => {
    const root = folder('poutine-queue-vault-')
    mkdirSync(join(root, 'locked'))
    mkdirSync(join(root, 'note'))
    writeFileSync(join(root, 'locked/a.md'), 'a')
    // Linking into note/ needs only note/ to be writable; unlinking from locked/ is refused.
    // A mode bit does not stop the owner on Windows, so an open without delete-share does.
    chmodSync(join(root, 'locked'), 0o555)
    const held = holdWithoutDeleteShare(join(root, 'locked/a.md'))
    const changes: VaultQueueChange[] = []
    try {
      await expect(applyVaultQueueOp(root, { type: 'move', from: 'locked/a.md', to: 'note/b.md' })).rejects.toBeInstanceOf(VaultOpPartialError)
      rmSync(join(root, 'note/b.md'))
      await expect(realQueue(root, changes).batch([
        { type: 'write', path: 'note/new.md', content: 'n' },
        { type: 'move', from: 'locked/a.md', to: 'note/b.md' },
      ])).rejects.toThrow(/The job's writes to locked\/a\.md, note\/b\.md could not be undone/u)
    } finally {
      held?.close()
      chmodSync(join(root, 'locked'), 0o755)
    }
    expect(readFileSync(join(root, 'locked/a.md'), 'utf8')).toBe('a')
    expect(readFileSync(join(root, 'note/b.md'), 'utf8')).toBe('a')
    expect(existsSync(join(root, 'note/new.md'))).toBe(false)
    expect(changes.map((change) => `${change.path} ${change.event}`)).toEqual(['note/new.md unlink', 'locked/a.md change', 'note/b.md change'])
  })
})

/** An open of `path` that shares read and write but not delete. Windows then refuses the unlink; a hard link still lands. */
function holdWithoutDeleteShare(path: string): { close: () => void } | null {
  if (hostPlatform() !== 'win32') return null
  const koffi = createRequire(import.meta.url)('koffi') as { load: (file: string) => { func: (signature: string) => (...args: unknown[]) => unknown } }
  const kernel = koffi.load('kernel32.dll')
  const createFile = kernel.func('void * __stdcall CreateFileW(str16 name, uint32_t access, uint32_t share, void *security, uint32_t disposition, uint32_t flags, void *template)')
  const closeHandle = kernel.func('int __stdcall CloseHandle(void *handle)')
  const handle = createFile(path, 0x80000000, 0x1 | 0x2, null, 3, 0x80, null)
  if (!handle) throw new Error(`CreateFileW failed for ${path}`)
  return { close: () => { closeHandle(handle) } }
}

function isLink(path: string) {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}
