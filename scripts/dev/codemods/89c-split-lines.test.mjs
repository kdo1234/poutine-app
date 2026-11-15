import { describe, expect, it } from 'vitest'
import { rewriteSource } from './89c-split-lines.mjs'

describe('89c line-split rewrite', () => {
  it('wraps a receiver and does not swallow return or in', () => {
    const js = rewriteSource('scripts/gate.mjs', "return stdout.split('\\n')\n")
    expect(js.text).toContain("return splitLines(stdout)")
    const py = rewriteSource('scripts/run/checks.py', "for line in text.split('\\n'):\n    pass\n")
    expect(py.text).toContain('for line in runlib.split_lines(text):')
  })
})
