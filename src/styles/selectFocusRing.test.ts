// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('native select focus ring', () => {
  it('is dropped in pointer mode by one rule in accessibility.css (a mouse pick leaves :focus-visible on a select)', () => {
    const css = readFileSync(resolve(__dirname, 'accessibility.css'), 'utf8')
    const rule = /html\[data-input="pointer"\] select:focus:focus \{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(rule).toContain('outline-color: transparent')
    expect(rule).toContain('box-shadow: none')
    expect(css).toMatch(/html\[data-input="pointer"\] \.settings-model-chooser\.settings-chooser-surface:has\(select:focus\)/)
  })
})
