import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'
import { chatFilePath } from '../src/services/chatVault'
import { vaultChatFilesDirectory } from './vaultChatFiles'

describe('vaultChatFilesDirectory', () => {
  it('is the folder chat files are written to', () => {
    const root = '/vault'
    expect(vaultChatFilesDirectory(root)).toBe(dirname(chatFilePath(root, 'chat_261013_090000_0a0a')))
  })
})
