// @vitest-environment node
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { LearnPack } from './packTypes'
import { MAX_EXCERPT_CODE_LINES, excerptCodeLines } from './codeExcerpt'

describe('excerptCodeLines', () => {
  it('counts code, not comments, blank lines or docstrings', () => {
    const source = ['# in def f(x):', '"""A docstring', 'over two lines."""', '', 'y = x + 1  # add one', '# ...', 'return y'].join('\n')
    expect(excerptCodeLines(source)).toBe(2)
  })

  it('treats a one-line docstring as a docstring', () => {
    expect(excerptCodeLines('"""One line."""\nreturn 1')).toBe(1)
  })
})

describe('the built pack', () => {
  it(`keeps every code excerpt to ${MAX_EXCERPT_CODE_LINES} lines of code`, () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const pack = JSON.parse(readFileSync(resolve(here, '../pack/learnPack.generated.json'), 'utf8')) as LearnPack
    const over = pack.concepts.flatMap((concept) =>
      concept.code.filter((slice) => excerptCodeLines(slice.source) > MAX_EXCERPT_CODE_LINES).map((slice) => `${concept.id}:${slice.id}`),
    )
    expect(over).toEqual([])
  })
})
