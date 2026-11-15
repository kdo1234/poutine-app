/**
 * The vault write queue's file effect (main's `apply`): mkdir, write, append, delete
 * and move. A directory symlink in the path is refused before mkdir or unlink, so a
 * clip written under `assets/` or a queue delete cannot create or remove a file
 * outside the vault (SEC-1). The parent-inode swap after this check stays the
 * recorded SEC-1 gap. Parent folders are made inside the vault only: a vault folder
 * that is gone fails the op instead of coming back empty (SE2).
 */
import { lstat, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { errnoCode } from '../src/domain/errors'
import { appendLineSync, ensureParentInsideVault, MoveUnfinishedError, movePathNoReplaceSync, removePathSync, removeTreeSync } from './atomicWrite'
import { logElectronError } from './logger'
import { type VaultFileOp, VaultOpPartialError } from './vaultWriteQueue'
import { writeVaultFileDurably } from './vaultDurableWrite'
import { assertNotSymlink, assertOpenedNoFollow, assertPathInsideVaultHasNoSymlink, assertVaultAncestorsHaveNoSymlink, openNoFollow } from './vaultPathTrust'

export type VaultQueueApplyHooks = {
  beforeTextWrite?: (absolutePath: string, content: string) => void
  contentHash?: (data: Buffer | string) => string
}

function absolute(root: string, relativePath: string) {
  return join(root, relativePath)
}

/**
 * A vault file's bytes, or null when nothing is at the path (the queue's `readBytes`, R11).
 * Throws for a symlink at the path or in a parent folder (dangling or not), a folder, or a file
 * it can't read, so a batch never undoes a deleted link into a plain copy of its target, which
 * may lie outside the vault (SEC-1). The bytes come from the fd `openNoFollow` returned.
 */
export async function readVaultQueueFileBytes(root: string, relativePath: string): Promise<Uint8Array | null> {
  await assertPathInsideVaultHasNoSymlink(root, relativePath)
  const handle = await openNoFollow(absolute(root, relativePath)).catch(nullWhenMissing)
  if (!handle) return null
  try {
    if (!(await handle.stat()).isFile()) throw new Error(`${relativePath} is not a regular file; a batch cannot undo it.`)
    // A Buffer is a Uint8Array: no second copy of the bytes the batch holds (R11).
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

/**
 * A vault file's UTF-8 text by vault-relative path, or null when nothing is at the path: the one
 * reader for every main port that reads vault text by relative path (the page store, the extraction
 * queue, page OCR, the clip import, the write queue). Refuses a symlink like `readVaultQueueFileBytes`,
 * so a shared vault's `<asset dir>/<pageId>.md` linked to ~/.ssh/id_ed25519 is never copied into a
 * synced note (SEC-1).
 */
export async function readVaultFileText(root: string, relativePath: string): Promise<string | null> {
  const bytes = await readVaultQueueFileBytes(root, relativePath)
  return bytes === null ? null : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
}

function nullWhenMissing(error: unknown): null {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null
  throw error
}

/** One queue file op. Throws when the path leaves the vault through a symlink. */
export async function applyVaultQueueOp(root: string, op: VaultFileOp, hooks: VaultQueueApplyHooks = {}): Promise<{ contentHash?: string }> {
  if (op.type === 'write' || op.type === 'writeBinary') {
    const path = absolute(root, op.path)
    const data = op.type === 'write' ? op.content : Buffer.from(op.bytes.buffer, op.bytes.byteOffset, op.bytes.byteLength)
    await assertPathInsideVaultHasNoSymlink(root, op.path)
    if (op.type === 'write') hooks.beforeTextWrite?.(path, op.content)
    ensureParentInsideVault(root, op.path)
    await writeVaultFileDurably(path, data, { vaultRoot: root })
    return { contentHash: hooks.contentHash?.(data) }
  }
  if (op.type === 'append') {
    const path = absolute(root, op.path)
    await assertPathInsideVaultHasNoSymlink(root, op.path)
    ensureParentInsideVault(root, op.path)
    await assertNotSymlink(path)
    await assertOpenedNoFollow(dirname(path))
    appendLineSync(path, op.content)
    return {}
  }
  if (op.type === 'delete') {
    const path = absolute(root, op.path)
    await assertVaultAncestorsHaveNoSymlink(root, op.path)
    const info = await lstat(path).catch(nullWhenMissing)
    if (!info) return {}
    // A symlink is removed as a link. `rm` of a directory symlink would delete the target.
    if (info.isDirectory() && !info.isSymbolicLink()) removeTreeSync(path)
    else removePathSync(path)
    return {}
  }
  const fromPath = absolute(root, op.from)
  const toPath = absolute(root, op.to)
  await assertPathInsideVaultHasNoSymlink(root, op.from)
  await assertPathInsideVaultHasNoSymlink(root, op.to)
  const fromInfo = await lstat(fromPath).catch((error: unknown) => {
    if (errnoCode(error) !== 'ENOENT') logElectronError('vault_write.move_stat_failed', error)
    return null
  })
  const contentHash = fromInfo?.isFile() && hooks.contentHash ? hooks.contentHash(await readFile(fromPath)) : undefined
  ensureParentInsideVault(root, op.to)
  await assertOpenedNoFollow(dirname(fromPath))
  await assertOpenedNoFollow(dirname(toPath))
  try {
    movePathNoReplaceSync(fromPath, toPath)
  } catch (error) {
    // Both paths name the file now: the queue keeps, tells and names them (R11).
    if (error instanceof MoveUnfinishedError) throw new VaultOpPartialError([op.from, op.to], error)
    throw error
  }
  return { contentHash }
}
