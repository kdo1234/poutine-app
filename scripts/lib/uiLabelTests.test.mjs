import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { grepBin } from './systemBins.mjs'
import { labelTestSelection, looksLikeUiText, quotedPattern, removedUiStrings } from './uiLabelTests.mjs'

const diff = (file, removed, added = []) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n${removed.map((l) => `-${l}`).join('\n')}\n${added.map((l) => `+${l}`).join('\n')}\n`

describe('removedUiStrings', () => {
  it('reads JSX text', () => {
    expect(removedUiStrings(diff('src/A.tsx', ['<button>Close this tab</button>'], ['<button>Close tab</button>']))).toEqual(['Close this tab'])
  })
  it('reads aria-label, title and label props', () => {
    const lines = ['<X aria-label="Open raw file" />', '<Y title={\'Show details\'} />', '<PhoneOverflowItem label="Raw note" />']
    expect(removedUiStrings(diff('src/A.tsx', lines))).toEqual(['Open raw file', 'Raw note', 'Show details'])
  })
  it('reads registry label fields in code and in yaml', () => {
    expect(removedUiStrings(diff('src/menu/r.ts', ["raw: { label: 'Open raw note text', onClick: f }"]))).toEqual(['Open raw note text'])
    expect(removedUiStrings(diff('shared/rules/menu.yaml', ['    label: Show ID'], ['    label: Copy ID']))).toEqual(['Show ID'])
  })
  it('skips a string that is still on an added line, identifiers, paths, templates and test files', () => {
    expect(removedUiStrings(diff('src/A.tsx', ['<b>Same text</b>'], ['<b>Same text</b> '])) ).toEqual([])
    expect(removedUiStrings(diff('src/A.tsx', ["label: 'foo'", "label: 'src/a/b.ts'", 'label: `Hi ${name}`']))).toEqual([])
    expect(removedUiStrings(diff('src/A.test.tsx', ['<b>Some text</b>']))).toEqual([])
    expect(removedUiStrings(diff('docs/a.md', ['<b>Some text</b>']))).toEqual([])
  })
  it('reads a bare string literal line and bare JSX text lines', () => {
    expect(removedUiStrings(diff('src/A.ts', ["  'Close this tab',"]))).toEqual(['Close this tab'])
    expect(removedUiStrings(diff('src/A.tsx', ['                Close this tab']))).toEqual(['Close this tab'])
  })
  it('judges what reads as UI text', () => {
    expect(looksLikeUiText('Raw file')).toBe(true)
    expect(looksLikeUiText('Save')).toBe(true)
    expect(looksLikeUiText('ab')).toBe(false)
    expect(looksLikeUiText('primary-button')).toBe(false)
  })
})

describe('labelTestSelection', () => {
  const lines = (n) => Array.from({ length: n }, (_, i) => `<b>Label number ${String.fromCharCode(65 + (i % 26))}${'x'.repeat(i)}</b>`)
  const grepOf = (table) => (strings) => new Map(strings.map((text) => [text, table[text] ?? []]))
  it('picks the tests the grep returns for the batch, once, sorted', async () => {
    const seen = []
    const result = await labelTestSelection(diff('src/A.tsx', ['<b>Close this tab</b>', '<b>Open raw</b>']), (strings) => (seen.push(strings), grepOf({ 'Close this tab': ['b.test.tsx'], 'Open raw': ['a.test.tsx', 'b.test.tsx'] })(strings)))
    expect(seen).toHaveLength(1)
    expect(result).toMatchObject({ tests: ['a.test.tsx', 'b.test.tsx'], widened: false })
  })
  it('selects nothing and does not grep when no string changed', async () => {
    const result = await labelTestSelection(diff('src/A.tsx', ['const a = 1']), () => { throw new Error('grepped') })
    expect(result).toMatchObject({ tests: [], widened: false, note: '' })
  })
  it('leaves out a generic string that names more than the generic cap, and names it', async () => {
    const many = Array.from({ length: 16 }, (_, i) => `t${i}.test.ts`)
    const result = await labelTestSelection(diff('src/A.tsx', ['<b>Done now</b>', '<b>Open raw</b>']), grepOf({ 'Done now': many, 'Open raw': ['a.test.ts'] }), 40, 15)
    expect(result.tests).toEqual(['a.test.ts'])
    expect(result.note).toContain('skipped generic: Done now (16 files)')
    expect((await labelTestSelection(diff('src/A.tsx', ['<b>Done now</b>']), grepOf({ 'Done now': many.slice(0, 15) }), 40, 15)).tests).toHaveLength(15)
  })
  it('takes the first strings past the cap and says so, without widening', async () => {
    const result = await labelTestSelection(diff('src/A.tsx', lines(6)), (strings) => new Map(strings.map((text) => [text, ['x.test.ts']])), 5)
    expect(result).toMatchObject({ tests: ['x.test.ts'], strings: 5, widened: false })
    expect(result.note).toContain('first 5 of 6 strings')
  })
})

describe('quotedPattern', () => {
  const hits = (text, line) => {
    try {
      execFileSync(grepBin, ['-i', '-E', '-q', '-e', quotedPattern(text)], { input: line })
      return true
    } catch {
      return false
    }
  }
  it('matches the text standing alone in a query and not inside a longer string', () => {
    expect(hits('Open raw', "getByText('Open raw')")).toBe(true)
    expect(hits('Open raw', 'name: /^open raw$/i')).toBe(true)
    expect(hits('Open raw', '<b>Open raw</b>')).toBe(true)
    expect(hits('Open raw', "getByText('Open raw note text')")).toBe(false)
    expect(hits('Done', "status: 'Not done yet'")).toBe(false)
  })
})
