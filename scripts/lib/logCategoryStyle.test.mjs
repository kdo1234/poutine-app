import { describe, expect, it } from 'vitest'
import { nonKebabLogCategories, rewriteNativeLogCategories } from './logCategoryStyle.mjs'

describe('log category style', () => {
  it('counts a snake_case PoutineNativeLogger category and not a kebab one or an event name', () => {
    const source = [
      'private static let log = PoutineNativeLogger(category: "watch_capture")',
      'private static let other = PoutineNativeLogger(category: "watch-capture")',
      'Self.log.info("native.watch_capture.stage", .safe([:]))',
      '// PoutineNativeLogger(category: "git_archive")',
      'logger: PoutineNativeLogging = PoutineNativeLogger(category: name),',
    ].join('\n')
    expect(nonKebabLogCategories(source)).toEqual(['watch_capture', 'name'])
  })

  it('rewrites snake_case categories to kebab-case and leaves event names', () => {
    const source = [
      'PoutineNativeLogger(category: "watch_capture")',
      'PoutineNativeLogger(category: "people_directory")',
      'PoutineNativeLogger(category: "watch-capture")',
      'Self.log.info("native.git_archive.commit.failed", .safe([:]))',
    ].join('\n')
    expect(rewriteNativeLogCategories(source)).toBe([
      'PoutineNativeLogger(category: "watch-capture")',
      'PoutineNativeLogger(category: "people-directory")',
      'PoutineNativeLogger(category: "watch-capture")',
      'Self.log.info("native.git_archive.commit.failed", .safe([:]))',
    ].join('\n'))
    expect(rewriteNativeLogCategories(rewriteNativeLogCategories(source))).toBe(rewriteNativeLogCategories(source))
  })
})
