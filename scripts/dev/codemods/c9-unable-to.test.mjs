import { splitLines } from '../../lib/splitLines.mjs'
import { describe, expect, it } from 'vitest'
import { applyEdits, swiftLineEdit, unableToEdits } from './c9-unable-to.mjs'

const run = (source) => applyEdits(source, unableToEdits('x.tsx', source))

describe('c9-unable-to', () => {
  it('a comment stays, a template head changes, Failed to fetch in a comment stays', () => {
    const source = [
      "// Could not stays; fetch says Failed to fetch",
      "const a = 'Could not save'",
      'const b = `Failed to write ${name}: ${why}`',
      "const c = new TypeError('Failed to fetch')",
      'const d = <p>Could not load {x}</p>',
    ].join('\n')
    expect(splitLines(run(source))).toEqual([
      "// Could not stays; fetch says Failed to fetch",
      "const a = 'Unable to save'",
      'const b = `Unable to write ${name}: ${why}`',
      "const c = new TypeError('Failed to fetch')",
      'const d = <p>Unable to load {x}</p>',
    ])
  })

  it('only a string that starts with the words changes', () => {
    expect(run("const a = 'The app Could not start'")).toBe("const a = 'The app Could not start'")
  })

  it('a Swift string changes, a comment does not', () => {
    expect(swiftLineEdit('call.reject("Failed to encode JPEG", code: x)')).toBe('call.reject("Unable to encode JPEG", code: x)')
    expect(swiftLineEdit('// "Could not" in a comment')).toBe('// "Could not" in a comment')
  })
})
