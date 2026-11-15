import { describe, expect, it } from 'vitest'
import { browserClipScreenshotAssetPaths } from './browserClipAssets'

describe('browserClipScreenshotAssetPaths', () => {
  it('keeps note ids in vault paths but not markdown paths', () => {
    expect(browserClipScreenshotAssetPaths('note_510d8ca6', 'screenshot')).toEqual({
      fullMarkdownPath: 'screenshot.webp',
      thumbMarkdownPath: 'screenshot_thumb.webp',
      fullVaultPath: 'note/assets/note_510d8ca6/screenshot.webp',
      thumbVaultPath: 'note/assets/note_510d8ca6/screenshot_thumb.webp',
    })
  })
})
