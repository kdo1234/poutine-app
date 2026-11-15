import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { parsedSource, unwrapExpression } from './parsedSource.mjs'

describe('parsedSource', () => {
  it('parses a text once per script kind while counters read it back to back, and parses a new text again', () => {
    const text = 'const a = <T,>(x: T) => x\n'
    const tree = parsedSource('a.ts', text, ts.ScriptKind.TS)
    expect(parsedSource('a.ts', text, ts.ScriptKind.TS)).toBe(tree)
    const tsx = parsedSource('a.tsx', text, ts.ScriptKind.TSX)
    expect(tsx).not.toBe(tree)
    expect(tsx.languageVariant).toBe(ts.LanguageVariant.JSX)
    expect(parsedSource('a.ts', text, ts.ScriptKind.TS)).toBe(tree)
    const edited = parsedSource('a.ts', `${text}const b = 1\n`, ts.ScriptKind.TS)
    expect(edited).not.toBe(tree)
    expect(edited.statements).toHaveLength(2)
    expect(parsedSource('a.ts', text, ts.ScriptKind.TS)).not.toBe(tree)
  })
})

describe('unwrapExpression', () => {
  it('strips parentheses, as, satisfies and non-null wrappers down to the identifier, and leaves a await alone', () => {
    const file = ts.createSourceFile('a.ts', '((x as any)! satisfies unknown); (await y)', ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const [first, second] = file.statements.map((statement) => statement.expression)
    const inner = unwrapExpression(first)
    expect(ts.isIdentifier(inner) && inner.text).toBe('x')
    expect(ts.isAwaitExpression(unwrapExpression(second))).toBe(true)
  })
})
