import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { renamePath } from './atomicWrite'
import {
  BackupDecryptError,
  closeBackupTransform,
  deriveBytes,
  discardPath,
  openBackupTransform,
  readExactAt,
  rethrowDecryptFailure,
  writeAll,
} from './backupFileIo'

/**
 * Password-protected backups. AES-256-GCM with PBKDF2-SHA256 (600000 iterations)
 * and 64 KiB chunks. The 12-byte nonce is a 7-byte prefix, a 4-byte counter, and
 * a final-chunk flag. Every chunk binds the header as additional data.
 */

const gcmMagic = Buffer.from('POUTGCM1', 'latin1')
const headerLength = 41
const gcmChunkSize = 65_536
const gcmIterations = 600_000
const tagLength = 16
const formatByte = 1
const kdfByte = 1

export function isGcmBackupPrefix(prefix: Buffer): boolean {
  return prefix.length >= gcmMagic.length && prefix.subarray(0, gcmMagic.length).equals(gcmMagic)
}

export async function encryptGcmBackup(plainPath: string, archivePath: string, password: string): Promise<void> {
  const partial = `${archivePath}.partial`
  discardPath(partial)
  try {
    await writeEncrypted(plainPath, partial, password)
    await renamePath(partial, archivePath)
  } catch (error) {
    discardPath(partial)
    throw error
  }
}

export async function decryptGcmBackup(sourcePath: string, destPath: string, password: string): Promise<void> {
  const partial = `${destPath}.partial`
  discardPath(partial)
  try {
    await readEncrypted(sourcePath, partial, password)
    await renamePath(partial, destPath)
  } catch (error) {
    discardPath(partial)
    discardPath(destPath)
    rethrowDecryptFailure(error)
  }
}

async function writeEncrypted(plainPath: string, destPath: string, password: string): Promise<void> {
  const salt = randomBytes(16)
  const noncePrefix = randomBytes(7)
  const header = encodeHeader(salt, noncePrefix)
  const key = await deriveBytes(password, salt, gcmIterations, 32)
  const opened = await openBackupTransform(plainPath, destPath)
  let complete = false
  try {
    await writeAll(opened.output.handle, header)
    const scratch = Buffer.alloc(gcmChunkSize)
    let pending = Buffer.alloc(0)
    let counter = 0
    while (true) {
      const { bytesRead } = await opened.input.read(scratch, 0, scratch.length)
      if (bytesRead === 0) break
      pending = pending.length === 0
        ? Buffer.from(scratch.subarray(0, bytesRead))
        : Buffer.concat([pending, scratch.subarray(0, bytesRead)])
      while (pending.length > gcmChunkSize) {
        const piece = pending.subarray(0, gcmChunkSize)
        pending = Buffer.from(pending.subarray(gcmChunkSize))
        await writeAll(opened.output.handle, sealChunk(key, header, noncePrefix, counter, piece, false))
        counter += 1
      }
    }
    await writeAll(opened.output.handle, sealChunk(key, header, noncePrefix, counter, pending, true))
    complete = true
  } finally {
    await closeBackupTransform(opened.input, opened.output, complete)
  }
}

async function readEncrypted(archivePath: string, plainPath: string, password: string): Promise<void> {
  const opened = await openBackupTransform(archivePath, plainPath)
  let complete = false
  try {
    if (opened.size < headerLength + tagLength) throw new BackupDecryptError()
    const header = Buffer.alloc(headerLength)
    await readExactAt(opened.input, header, 0)
    const parsed = parseHeader(header)
    const key = await deriveBytes(password, parsed.salt, gcmIterations, 32)
    let offset = headerLength
    let counter = 0
    while (offset < opened.size) {
      const remaining = opened.size - offset
      const finalChunk = remaining <= gcmChunkSize + tagLength
      const cipherLength = finalChunk ? remaining - tagLength : gcmChunkSize
      if (cipherLength < 0 || cipherLength > gcmChunkSize) throw new BackupDecryptError()
      const ciphertext = Buffer.alloc(cipherLength)
      const tag = Buffer.alloc(tagLength)
      await readExactAt(opened.input, ciphertext, offset)
      await readExactAt(opened.input, tag, offset + cipherLength)
      const plain = openChunk(key, header, parsed.noncePrefix, counter, ciphertext, tag, finalChunk)
      await writeAll(opened.output.handle, plain)
      offset += cipherLength + tagLength
      counter += 1
      if (finalChunk && offset !== opened.size) throw new BackupDecryptError()
    }
    complete = true
  } catch (error) {
    rethrowDecryptFailure(error)
  } finally {
    await closeBackupTransform(opened.input, opened.output, complete)
  }
}

function encodeHeader(salt: Buffer, noncePrefix: Buffer): Buffer {
  const header = Buffer.alloc(headerLength)
  gcmMagic.copy(header, 0)
  header.writeUInt8(formatByte, 8)
  header.writeUInt8(kdfByte, 9)
  header.writeUInt32BE(gcmIterations, 10)
  salt.copy(header, 14)
  noncePrefix.copy(header, 30)
  header.writeUInt32BE(gcmChunkSize, 37)
  return header
}

function parseHeader(header: Buffer): { salt: Buffer; noncePrefix: Buffer } {
  if (!isGcmBackupPrefix(header) || header.length !== headerLength) throw new BackupDecryptError()
  if (header.readUInt8(8) !== formatByte || header.readUInt8(9) !== kdfByte) throw new BackupDecryptError()
  if (header.readUInt32BE(10) !== gcmIterations || header.readUInt32BE(37) !== gcmChunkSize) throw new BackupDecryptError()
  return {
    salt: Buffer.from(header.subarray(14, 30)),
    noncePrefix: Buffer.from(header.subarray(30, 37)),
  }
}

function chunkNonce(noncePrefix: Buffer, counter: number, finalChunk: boolean): Buffer {
  if (counter > 0xffffffff) throw new BackupDecryptError()
  const nonce = Buffer.alloc(12)
  noncePrefix.copy(nonce, 0)
  nonce.writeUInt32BE(counter, 7)
  nonce.writeUInt8(finalChunk ? 1 : 0, 11)
  return nonce
}

function sealChunk(key: Buffer, header: Buffer, noncePrefix: Buffer, counter: number, plain: Buffer, finalChunk: boolean): Buffer {
  const cipher = createCipheriv('aes-256-gcm', key, chunkNonce(noncePrefix, counter, finalChunk), { authTagLength: tagLength })
  cipher.setAAD(header)
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()])
}

function openChunk(key: Buffer, header: Buffer, noncePrefix: Buffer, counter: number, ciphertext: Buffer, tag: Buffer, finalChunk: boolean): Buffer {
  const decipher = createDecipheriv('aes-256-gcm', key, chunkNonce(noncePrefix, counter, finalChunk), { authTagLength: tagLength })
  decipher.setAAD(header)
  decipher.setAuthTag(tag)
  const plain = decipher.update(ciphertext)
  try {
    return Buffer.concat([plain, decipher.final()])
  } catch {
    // The tag check is the only way GCM's final() fails, and Node throws it with no code: a wrong password or a changed file.
    throw new BackupDecryptError()
  }
}

