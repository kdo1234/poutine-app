// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { sourceFilesUnder } from './referenceIdentityScan'

// STORE-4: a chat is written only by the device that started it. Every write of a chat's files goes
// through chatVault.ts (its writers refuse another device's chat) or the delete operation (whose
// permission is chatDeletePermission); no other file writes chat/.
const owners = new Set(['src/services/chatVault.ts', 'src/app/deleteOperationRunner.ts'])
const chatPath = /chatFilePath|chatMessagesFilePath|chatMessagesPath/u
const writeCall = /writeFile|deleteFile|writeVaultText|moveFile/u

describe('chat writers', () => {
  it('no file outside chatVault.ts and the delete operation writes chat/', () => {
    const offenders = sourceFilesUnder('src')
      .filter((file) => !owners.has(file))
      .filter((file) => readFileSync(file, 'utf8').split('\n').some((line) => chatPath.test(line) && writeCall.test(line)))
    expect(offenders).toEqual([])
  })
})
