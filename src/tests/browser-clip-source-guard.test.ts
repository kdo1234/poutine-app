// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('browser clip source guards', () => {
  it('does not hand-roll document TOML in Electron main', () => {
    const source = readFileSync('electron/main.ts', 'utf8')

    expect(source).not.toContain('documentTomlDocument')
    expect(source).not.toMatch(/function\s+\w*document\w*Toml\w*\(/u)
    expect(source).not.toContain('format = "poutine.document.v1"')
  })
})
