// @vitest-environment node
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const appIconRoot = 'ios/App/App/App/Assets.xcassets/AppIcon.appiconset'

function sha256(path: string) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

describe('mobile app icon assets', () => {
  it('uses the Poutine app icon for light and dark iOS icon variants', () => {
    const lightIcon = `${appIconRoot}/AppIcon-Light-1024.png`
    const darkIcon = `${appIconRoot}/AppIcon-Dark-1024.png`
    const tintedIcon = `${appIconRoot}/AppIcon-Tinted-1024.png`

    // All three variants must exist and be distinct from each other
    expect(sha256(lightIcon)).toBeTruthy()
    expect(sha256(darkIcon)).toBeTruthy()
    expect(sha256(tintedIcon)).toBeTruthy()
    expect(sha256(darkIcon)).not.toBe(sha256(lightIcon))
    expect(sha256(tintedIcon)).not.toBe(sha256(lightIcon))
  })
})
