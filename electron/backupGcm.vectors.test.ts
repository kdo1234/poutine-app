import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../src/test/tempDirs'
import { decryptGcmBackup } from './backupGcm'

/**
 * SY9: the Mac-written `.tgz.enc` cases that iOS (BackupGcmTests.swift) decrypts too, so the two
 * apps read one format. Each case decrypts here to its plaintext (byte i is i % 251).
 */
const vectors = JSON.parse(readFileSync(join(__dirname, '../shared/contracts/backup-gcm/mac-written-cases.json'), 'utf8')) as {
  password: string
  cases: Array<{ plaintextLength: number; archiveBase64: string }>
}

function expectedPlaintext(length: number): Buffer {
  const plain = Buffer.alloc(length)
  for (let index = 0; index < length; index += 1) plain[index] = index % 251
  return plain
}

describe('backupGcm shared vectors', () => {
  const temp = useTempDirs('poutine-gcm-vectors-')

  it.each(vectors.cases.map((vector) => [vector.plaintextLength, vector] as const))('decrypts the %i-byte case', async (_length, vector) => {
    const dir = temp.make()
    writeFileSync(join(dir, 'case.tgz.enc'), Buffer.from(vector.archiveBase64, 'base64'))
    await decryptGcmBackup(join(dir, 'case.tgz.enc'), join(dir, 'case.tgz'), vectors.password)
    expect(readFileSync(join(dir, 'case.tgz')).equals(expectedPlaintext(vector.plaintextLength))).toBe(true)
  })
})
