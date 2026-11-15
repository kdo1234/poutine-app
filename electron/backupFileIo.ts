import { pbkdf2 } from 'node:crypto'
import { open, type FileHandle } from 'node:fs/promises'
import { openAtomicWriteHandle, removePathSync, type AtomicWriteHandle } from './atomicWrite'
import { errorCode } from '../src/domain/errorText/errorCore.ts'

const backupDecryptFailureMessage = 'Wrong password or damaged backup'

/** A password-protected backup did not decrypt to a complete archive. */
export class BackupDecryptError extends Error {
  constructor() {
    super(backupDecryptFailureMessage)
    this.name = 'BackupDecryptError'
  }
}

export function rethrowDecryptFailure(error: unknown): never {
  if (error instanceof BackupDecryptError) throw error
  // Node's codes for a ciphertext or stream that does not decrypt or inflate (a GCM tag failure has none: openChunk throws it).
  const code = errorCode(error)
  if (code === 'ERR_OSSL_BAD_DECRYPT' || code === 'ERR_OSSL_WRONG_FINAL_BLOCK_LENGTH' || code === 'Z_DATA_ERROR' || code === 'Z_BUF_ERROR') {
    throw new BackupDecryptError()
  }
  throw error
}

/** The first bytes of a backup, or a shorter buffer when the file is shorter. */
export async function readArchivePrefix(path: string): Promise<Buffer> {
  const handle = await open(path, 'r')
  try {
    const prefix = Buffer.alloc(8)
    const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0)
    return prefix.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

export function discardPath(path: string): void {
  try {
    removePathSync(path)
  } catch (error) {
    const code = (error as { code?: string } | null)?.code
    if (code !== 'ENOENT') throw error
  }
}

export async function writeAll(handle: FileHandle, bytes: Buffer): Promise<void> {
  let offset = 0
  while (offset < bytes.length) {
    const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset)
    if (bytesWritten <= 0) {
      const error = new Error('The backup file could not be written.') as NodeJS.ErrnoException
      error.code = 'ENOSPC'
      throw error
    }
    offset += bytesWritten
  }
}

/** Opens a backup for reading and an atomic write for its output. The caller ends both with `closeBackupTransform`. */
export async function openBackupTransform(sourcePath: string, destPath: string): Promise<{ input: FileHandle; output: AtomicWriteHandle; size: number }> {
  const input = await open(sourcePath, 'r')
  try {
    const output = await openAtomicWriteHandle(destPath, 0o600)
    try {
      return { input, output, size: (await input.stat()).size }
    } catch (error) {
      await output.abort()
      throw error
    }
  } catch (error) {
    await input.close()
    throw error
  }
}

/** Closes the input. The output is published when `complete`, else dropped and the destination keeps its old bytes. */
export async function closeBackupTransform(input: FileHandle, output: AtomicWriteHandle, complete: boolean): Promise<void> {
  await input.close()
  if (complete) await output.commit()
  else await output.abort()
}

/** Reads `bytes.length` bytes at `position`. A short file is a damaged backup. */
export function deriveBytes(password: string, salt: Buffer, iterations: number, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    pbkdf2(password, salt, iterations, length, 'sha256', (error, key) => {
      if (error) reject(error)
      else resolve(key)
    })
  })
}

export async function readExactAt(handle: FileHandle, bytes: Buffer, position: number): Promise<void> {
  let offset = 0
  while (offset < bytes.length) {
    const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, position + offset)
    if (bytesRead <= 0) throw new BackupDecryptError()
    offset += bytesRead
  }
}
