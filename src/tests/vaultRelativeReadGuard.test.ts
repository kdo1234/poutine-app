import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sourceFilesUnder } from './referenceIdentityScan'

/**
 * SEC-1: main reads vault text or bytes by vault-relative path only through `readVaultFileText` /
 * `readVaultQueueFileBytes` (electron/vaultQueueApply.ts), which refuse a symlink. `readVaultTextOrNull`
 * is a plain readFile and `readFileNoFollow` realpaths first: both follow a link at the path, so a
 * shared vault's page linked to ~/.ssh/id_ed25519 would be copied into a synced note.
 */
const repoRoot = join(import.meta.dirname, '../..')
const followingReadOfJoinedPath = /(?:readVaultTextOrNull|readFileNoFollow)\((?:join|absolute)\(/gu

describe('vault-relative reads in main refuse symlinks (SEC-1)', () => {
  it('no electron module reads a joined vault path through a reader that follows symlinks', () => {
    const hits = sourceFilesUnder(join(repoRoot, 'electron'))
      .flatMap((file) => (readFileSync(file, 'utf8').match(followingReadOfJoinedPath) ?? []).map((hit) => `${relative(repoRoot, file)}: ${hit}`))
    expect(hits).toEqual([])
  })
})
