// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { swiftWithoutComments } from './swiftSourceText'

// SM3 (no Swift toolchain runs the Share extension in the gate, so its code is pinned here): the
// Mac extension stages every file like iOS, through the one shared staging helper, and loses
// nothing without a log line and a manifest failure.
describe('Mac Share extension (SM3)', () => {
  const source = swiftWithoutComments(readFileSync('mac/ShareExtension/PoutineShareExtension.swift', 'utf8'))
  const iosController = swiftWithoutComments(readFileSync('ios/ShareExtension/ShareViewController.swift', 'utf8'))
  const plist = readFileSync('mac/ShareExtension/Info.plist', 'utf8')

  it('copies files with loadFileRepresentation through the shared ShareStaging, never reading or base64ing them', () => {
    expect(source).toContain('import PoutineShareStagingApple')
    expect(source).toContain('staging.stageFile(')
    expect(iosController).toContain('staging.stageFile(')
    expect(source).not.toMatch(/Data\(contentsOf:|base64EncodedString|imageDataUrl|tiffRepresentation/u)
  })

  it('takes the MIME type from the UTType and keeps every file up to the activation maximum', () => {
    expect(source).toContain('type.preferredMIMEType')
    const max = /NSExtensionActivationSupportsAttachmentsWithMaxCount<\/key>\s*<integer>(\d+)<\/integer>/u.exec(plist)?.[1]
    expect(/static let maxFiles = (\d+)\b/u.exec(source)?.[1]).toBe(max)
    expect(source).not.toMatch(/if self\[keyPath: keyPath\] == nil/u)
  })

  it('logs and records every failure, including a missing app group container', () => {
    expect(source).toMatch(/containerURL\(forSecurityApplicationGroupIdentifier: appGroupId\) else \{\s*logger\.error\("native\.share\.container_missing"/u)
    const failures = source.match(/manifest\.addFailure\(/gu) ?? []
    const logged = source.match(/logger\.error\("native\.share\.(?:item_unreadable|too_many_files|copy_failed)"/gu) ?? []
    expect(failures).toHaveLength(3)
    expect(logged).toHaveLength(3)
  })
})
