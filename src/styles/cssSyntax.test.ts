// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const stylesDir = resolve(__dirname)

/** Returns the first structural error (unclosed comment/string/block, stray `}`), or null. */
export function findCssStructureError(css: string): string | null {
  const openBlocks: number[] = []
  let line = 1
  for (let i = 0, step = 1; i < css.length; i += step, step = 1) {
    const ch = css[i]
    if (ch === '\n') line += 1
    else if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      if (end < 0) return `line ${line}: unclosed comment`
      line += css.slice(i, end).split('\n').length - 1
      step += end + 1 - i
    } else if (ch === '"' || ch === "'") {
      let j = i + 1
      while (j < css.length && css[j] !== ch && css[j] !== '\n') j += css[j] === '\\' ? 2 : 1
      if (css[j] !== ch) return `line ${line}: unclosed string`
      step += j - i
    } else if (ch === '{') openBlocks.push(line)
    else if (ch === '}') {
      if (openBlocks.length === 0) return `line ${line}: unexpected }`
      openBlocks.pop()
    }
  }
  return openBlocks.length > 0 ? `line ${openBlocks[openBlocks.length - 1]}: unclosed block` : null
}

describe('stylesheet structure', () => {
  it('reports an unclosed block left by a bad merge', () => {
    expect(findCssStructureError('.a {\n  color: red;\n\n.b {\n  color: blue;\n}\n')).toBe('line 1: unclosed block')
    expect(findCssStructureError('.a { content: "}"; } /* { */')).toBeNull()
  })

  it.each(readdirSync(stylesDir).filter((name) => name.endsWith('.css')))('%s has balanced blocks', (name) => {
    expect(findCssStructureError(readFileSync(resolve(stylesDir, name), 'utf8'))).toBeNull()
  })
})
