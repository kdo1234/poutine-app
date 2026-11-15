import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { rewriteSource } from './52-n2-lf-splits.mjs'

const bs = '\\'

function qSplit(receiver) {
  return `${receiver}.split('${bs}n')`
}

function reSplit(receiver, flags = '') {
  return `${receiver}.split(/${bs}n/${flags})`
}

describe('52-n2 line-split rewrite', () => {
  it('wraps a quote split and a regex split without a second import', () => {
    const js = rewriteSource('scripts/gate.mjs', `return ${qSplit('stdout')}\nconst rows = ${reSplit('text', 'g')}\n`)
    expect(js.replacements).toBe(2)
    expect(js.text).toContain('return splitLines(stdout)')
    expect(js.text).toContain('const rows = splitLines(text)')
    expect(js.text).toContain("import { splitLines } from './lib/splitLines.mjs'")
    expect(js.text.match(/import \{ splitLines \}/gu)).toHaveLength(1)
  })

  it('does not add an import that is already there', () => {
    const src = `import { splitLines } from './lib/splitLines.mjs'\nconst lines = ${qSplit('text')}\n`
    const js = rewriteSource('scripts/gate.mjs', src)
    expect(js.text.match(/from '\.\/lib\/splitLines\.mjs'/gu)).toHaveLength(1)
    expect(js.text).toContain('const lines = splitLines(text)')
  })

  it('leaves a limit, a CRLF class, and an optional chain alone or refused', () => {
    const limit = rewriteSource('scripts/gate.mjs', `return text.split('${bs}n', 2)\n`)
    expect(limit).toEqual({ text: `return text.split('${bs}n', 2)\n`, replacements: 0 })
    const crlf = rewriteSource('scripts/gate.mjs', `return text.split(/${bs}r?${bs}n/u)\n`)
    expect(crlf.replacements).toBe(0)
    expect(crlf.text).toContain(`split(/${bs}r?${bs}n/u)`)
    const chain = rewriteSource('scripts/gate.mjs', `return text?.${qSplit('').slice(1)}\n`)
    expect(chain.error).toMatch(/optional chain/)
  })

  it('keeps the owner splits and rewrites a later one', () => {
    const js = `export function splitLines(text) {\n  return ${qSplit('text')}\n}\nexport function other(text) {\n  return ${qSplit('text')}\n}\n`
    const rewritten = rewriteSource('scripts/lib/splitLines.mjs', js)
    expect(rewritten.text).toContain(`return ${qSplit('text')}`)
    expect(rewritten.text).toContain('export function other(text) {\n  return splitLines(text)\n}')
    const py = `def split_lines(text):\n    return ${qSplit('text')}\n\ndef other(text):\n    return ${qSplit('text')}\n`
    const pyOut = rewriteSource('scripts/run/runlib.py', py)
    expect(pyOut.text).toContain(`def split_lines(text):\n    return ${qSplit('text')}`)
    expect(pyOut.text).toContain('return split_lines(text)')
    expect(pyOut.text).not.toContain('import runlib')
  })

  it('routes a scripts/run split through runlib and keeps register-plugin-once', () => {
    const py = rewriteSource('scripts/run/checks.py', `import os\n\nfor line in ${qSplit('text')}:\n    pass\n`)
    expect(py.text).toContain('for line in runlib.split_lines(text):')
    expect(py.text).toContain('import runlib')
    const concern = rewriteSource('scripts/check-concern-owners.mjs', `const id = 'register-plugin-once'\nconst lines = ${qSplit('raw')}\n`)
    expect(concern.text).toContain("const id = 'register-plugin-once'")
    expect(concern.text).toContain('const lines = splitLines(raw)')
  })

  it('dry-run reports no remaining pin splits', () => {
    const out = execFileSync(process.execPath, ['scripts/dev/codemods/52-n2-lf-splits.mjs'], { encoding: 'utf8' })
    expect(out).toBe('would change 0 files, 0 splits\n')
  })
})
