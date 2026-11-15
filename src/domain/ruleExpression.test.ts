import { describe, expect, it } from 'vitest'
import { ruleExpressionIdentifiers } from './ruleExpression'

describe('ruleExpressionIdentifiers', () => {
  it('reads each identifier', () => {
    expect(ruleExpressionIdentifiers("record.a == 'x' && size(record.b) > 0")).toEqual(['record.a', 'record.b'])
  })

  it.each([
    ['refuses a single =', "record.a = 'x'"],
    ['refuses unbalanced parentheses', "(record.a == 'x'"],
    ['refuses trailing tokens', "record.a == 'x' record.b"],
  ])('%s', (_name, expression) => {
    expect(() => ruleExpressionIdentifiers(expression)).toThrow()
  })
})
