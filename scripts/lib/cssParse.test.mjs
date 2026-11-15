import { describe, expect, it } from 'vitest'
import { cssFilesOf, cssParseProblems } from './cssParse.mjs'

const sources = {
  'a.css': '.a { color: red; }\n',
  'b.css': '.a {,\n.b {\n  color: red;\n}\n',
  'c.css': '.a { color: red; }\n}\n',
  'd.ts': 'not css {,',
}

describe('cssParseProblems', () => {
  it('names the file, line and reason of a CSS file that does not parse, and passes a good one', () => {
    expect(cssParseProblems(['a.css'], (f) => sources[f])).toEqual([])
    expect(cssParseProblems(['b.css'], (f) => sources[f])).toEqual(['b.css:1:1: Unclosed block'])
    expect(cssParseProblems(['c.css'], (f) => sources[f])).toEqual(['c.css:2:1: Unexpected }'])
  })

  it('looks only at .css files', () => {
    expect(cssFilesOf(['a.css', 'd.ts', 'x.scss'])).toEqual(['a.css'])
    expect(cssParseProblems(['d.ts'], (f) => sources[f])).toEqual([])
  })
})
