// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { readScannedFiles } from './sourceFileScanner'

// Share, outbox, picker and vault attachment names follow one rule: `SourceFileName.sanitized`
// (PoutineShareStagingApple), pinned to the TS `sanitizeSourceFileName` by
// shared/contracts/source-file-names.json. A second Swift name sanitizer built from
// `lastPathComponent` plus a character filter would split on `/` only, keep `..` and let the
// rules drift apart again.
const owner = 'swift/PoutineSyncCore/Sources/PoutineShareStagingApple/SourceFileName.swift'
const lastComponentThenFilter = /as NSString\)\.lastPathComponent(?:(?!\n\s*\n)[\s\S]){0,400}?CharacterSet/u
const nameCharacterSet = /charactersIn:\s*"-_\. ?"/u

describe('one Swift attachment file-name rule', () => {
  it('no Swift source but the owner builds a name from lastPathComponent and a character filter', async () => {
    const ownerSource = await readFile('swift/PoutineSyncCore/Sources/PoutineShareStagingApple/SourceFileName.swift', 'utf8')
    expect(ownerSource).toContain('public static func sanitized(')
    const files = (await readScannedFiles(['ios', 'swift', 'mac'], { sourceExtensions: new Set(['.swift']) }))
      .filter((file) => !/\/(?:Tests|UITests)\//u.test(file.relativePath))
    expect(files.length).toBeGreaterThan(50)
    for (const file of files) {
      if (file.relativePath === owner) continue
      expect(file.text, `${file.relativePath} sanitizes a name by lastPathComponent`).not.toMatch(lastComponentThenFilter)
      expect(file.text, `${file.relativePath} filters name characters with its own CharacterSet`).not.toMatch(nameCharacterSet)
    }
  })
})
