import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { unwrapExpression } from './unwrapExpression.mjs'

/** The expression of `x = <source>`, as the checks see it. */
function expressionOf(source) {
  const file = ts.createSourceFile('a.ts', `x = ${source}`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  return file.statements[0].expression.right
}

describe('unwrapExpression', () => {
  it.each([
    ['(foo)', {}, 'foo'],
    ['foo as Bar', {}, 'foo'],
    ['foo satisfies Bar', {}, 'foo'],
    ['((foo as Bar) satisfies Baz)', {}, 'foo'],
    ['foo!', {}, 'foo!'],
    ['foo!', { nonNull: true }, 'foo'],
    ['await foo', {}, 'await foo'],
    ['await foo', { await: true }, 'foo'],
    ['(await foo!)', { nonNull: true, await: true }, 'foo'],
  ])('%s with %j gives %s', (source, also, expected) => {
    expect(unwrapExpression(expressionOf(source), also).getText()).toBe(expected)
  })

  it('strips a type assertion only when asked', () => {
    const node = ts.createSourceFile('a.ts', 'x = <Bar>foo', ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
      .statements[0].expression.right
    expect(unwrapExpression(node, {}).getText()).toBe('<Bar>foo')
    expect(unwrapExpression(node, { typeAssertion: true }).getText()).toBe('foo')
  })
})
